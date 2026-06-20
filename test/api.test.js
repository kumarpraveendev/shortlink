import assert from "node:assert/strict";
import { after, test } from "node:test";

import request from "supertest";

import { createApp } from "../src/server.js";

// A tiny in-memory stand-in for the Redis store, so the API tests need no Redis.
class FakeStore {
  constructor() { this.links = new Map(); this.hits = new Map(); this.up = true; }
  async ping() { if (!this.up) throw new Error("down"); return true; }
  async createLink(url) { const c = "abc1234"; this.links.set(c, url); return c; }
  async resolve(code) {
    if (!this.links.has(code)) return null;
    this.hits.set(code, (this.hits.get(code) || 0) + 1);
    return this.links.get(code);
  }
  async stats(code) {
    if (!this.links.has(code)) return null;
    return { url: this.links.get(code), hits: this.hits.get(code) || 0 };
  }
  async close() {}
}

function app(state) { return createApp(new FakeStore(), state); }

test("liveness is always ok", async () => {
  const res = await request(app()).get("/healthz");
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "ok");
});

test("readiness is 200 when redis is up", async () => {
  const res = await request(app()).get("/readyz");
  assert.equal(res.status, 200);
});

test("readiness flips to 503 while shutting down", async () => {
  const state = { shuttingDown: true };
  const res = await request(app(state)).get("/readyz");
  assert.equal(res.status, 503);
});

test("readiness is 503 when redis is down (but does not crash)", async () => {
  const store = new FakeStore(); store.up = false;
  const res = await request(createApp(store)).get("/readyz");
  assert.equal(res.status, 503);
});

test("create + resolve round-trips and redirects", async () => {
  const a = app();
  const created = await request(a).post("/api/links").send({ url: "https://example.com/page" });
  assert.equal(created.status, 201);
  assert.match(created.body.shortUrl, /\/abc1234$/);

  const resolved = await request(a).get(`/${created.body.code}`).redirects(0);
  assert.equal(resolved.status, 302);
  assert.equal(resolved.headers.location, "https://example.com/page");
});

test("rejects a non-http URL", async () => {
  const res = await request(app()).post("/api/links").send({ url: "javascript:alert(1)" });
  assert.equal(res.status, 400);
});

test("unknown code is 404", async () => {
  const res = await request(app()).get("/nope999");
  assert.equal(res.status, 404);
});

test("stats counts hits", async () => {
  const a = app();
  const { body } = await request(a).post("/api/links").send({ url: "https://example.com" });
  await request(a).get(`/${body.code}`).redirects(0);
  await request(a).get(`/${body.code}`).redirects(0);
  const stats = await request(a).get(`/api/links/${body.code}`);
  assert.equal(stats.body.hits, 2);
});

test("metrics endpoint exposes prometheus text", async () => {
  const res = await request(app()).get("/metrics");
  assert.equal(res.status, 200);
  assert.match(res.text, /http_request_duration_seconds/);
});
