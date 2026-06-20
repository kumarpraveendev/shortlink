// The data layer: a thin wrapper over Redis. Two keys per link:
//   link:<code>  -> the original URL
//   hits:<code>  -> a visit counter (INCR on each resolve)
import { randomBytes } from "node:crypto";

import Redis from "ioredis";

import { config } from "./config.js";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

function shortCode(length) {
  const bytes = randomBytes(length);
  let code = "";
  for (let i = 0; i < length; i++) code += ALPHABET[bytes[i] % ALPHABET.length];
  return code;
}

export class Store {
  constructor(redis) {
    // `redis` is injectable so tests can pass a fake; production builds the real one.
    this.redis =
      redis ??
      new Redis({
        host: config.redis.host,
        port: config.redis.port,
        password: config.redis.password,
        lazyConnect: false,
        maxRetriesPerRequest: 2,
      });
  }

  // Readiness depends on this: if Redis isn't reachable, we shouldn't take traffic.
  async ping() {
    const reply = await this.redis.ping();
    return reply === "PONG";
  }

  async createLink(url) {
    const code = shortCode(config.codeLength);
    // NX = don't overwrite if the code somehow already exists.
    const ok = await this.redis.set(`link:${code}`, url, "NX");
    if (ok !== "OK") return this.createLink(url); // astronomically rare collision
    return code;
  }

  async resolve(code) {
    const url = await this.redis.get(`link:${code}`);
    if (url === null) return null;
    await this.redis.incr(`hits:${code}`);
    return url;
  }

  async stats(code) {
    const [url, hits] = await this.redis.mget(`link:${code}`, `hits:${code}`);
    if (url === null) return null;
    return { url, hits: Number(hits) || 0 };
  }

  async close() {
    await this.redis.quit();
  }
}
