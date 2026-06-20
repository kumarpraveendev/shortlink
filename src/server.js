import { hostname } from "node:os";

import express from "express";
import pinoHttp from "pino-http";
import pino from "pino";
import client from "prom-client";

import { config } from "./config.js";
import { Store } from "./store.js";

const log = pino({ level: process.env.LOG_LEVEL || "info" });

// --- metrics ---------------------------------------------------------------
// Default process metrics + one request histogram. We label by the *route
// pattern* (e.g. "/api/links/:code"), never the raw URL, so a flood of distinct
// short codes can't blow up metric cardinality.
client.collectDefaultMetrics();
const httpDuration = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "route", "status"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
});

const RESERVED = new Set(["healthz", "readyz", "metrics", "api", "favicon.ico"]);

export function createApp(store, state = { shuttingDown: false }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "8kb" }));
  app.use(pinoHttp({ logger: log }));

  app.use((req, res, next) => {
    const end = httpDuration.startTimer();
    res.on("finish", () =>
      end({ method: req.method, route: req.route?.path ?? "unmatched", status: res.statusCode }),
    );
    next();
  });

  // Service identity — `instance` is the pod's hostname, so you can see which
  // replica served you (handy when you scale up or watch a rolling update).
  app.get("/", (_req, res) =>
    res.json({ service: "shortlink", version: process.env.APP_VERSION || "dev", instance: hostname() }),
  );

  // Liveness: is the process itself healthy? Cheap and dependency-free. If this
  // fails, Kubernetes RESTARTS the pod — so it must not depend on Redis.
  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));

  // Readiness: should this pod receive traffic right now? It depends on Redis,
  // and goes 503 the moment we start shutting down — so Kubernetes pulls the pod
  // out of the Service before we stop accepting connections. (Failing this does
  // NOT restart the pod — that's the whole point of separating the two.)
  app.get("/readyz", async (_req, res) => {
    if (state.shuttingDown) return res.status(503).json({ status: "shutting_down" });
    try {
      await store.ping();
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "redis_unavailable" });
    }
  });

  app.get("/metrics", async (_req, res) => {
    res.set("Content-Type", client.register.contentType);
    res.send(await client.register.metrics());
  });

  // Create a short link.
  app.post("/api/links", async (req, res) => {
    const url = req.body?.url;
    if (!isValidHttpUrl(url)) return res.status(400).json({ error: "body must be { url: <http(s) URL> }" });
    const code = await store.createLink(url);
    res.status(201).json({ code, shortUrl: `${config.baseUrl}/${code}` });
  });

  // Stats for a link.
  app.get("/api/links/:code", async (req, res) => {
    const s = await store.stats(req.params.code);
    if (!s) return res.status(404).json({ error: "not found" });
    res.json({ code: req.params.code, ...s });
  });

  // Resolve + redirect. Last route so it can't shadow the ones above.
  app.get("/:code", async (req, res) => {
    if (RESERVED.has(req.params.code)) return res.status(404).json({ error: "not found" });
    const url = await store.resolve(req.params.code);
    if (!url) return res.status(404).json({ error: "not found" });
    res.redirect(302, url);
  });

  return app;
}

function isValidHttpUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

// --- startup + graceful shutdown -------------------------------------------

function start() {
  const store = new Store();
  const state = { shuttingDown: false };
  const app = createApp(store, state);
  const server = app.listen(config.port, () =>
    log.info(`shortlink listening on :${config.port}`),
  );

  // Kubernetes sends SIGTERM, then waits terminationGracePeriodSeconds before
  // SIGKILL. We: (1) flip readiness to 503 so we're removed from the Service,
  // (2) stop accepting new connections and drain in-flight ones, (3) close
  // Redis, (4) exit. A timer force-exits if a request hangs.
  async function shutdown(signal) {
    log.info(`${signal} received — draining`);
    state.shuttingDown = true;

    const force = setTimeout(() => {
      log.error("drain timed out — forcing exit");
      process.exit(1);
    }, config.shutdownTimeoutMs);
    force.unref();

    server.close(async () => {
      await store.close();
      log.info("drained cleanly — exiting");
      process.exit(0);
    });
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

// Only auto-start when run directly (so tests can import createApp in isolation).
if (process.argv[1] && process.argv[1].endsWith("server.js")) start();
