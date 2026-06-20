// 12-factor config: everything comes from the environment, with safe defaults for
// local dev. In Kubernetes these are injected from a ConfigMap (plain values) and
// a Secret (the Redis password) — see k8s/base/.
export const config = {
  port: Number(process.env.PORT) || 8080,
  baseUrl: process.env.BASE_URL || "http://localhost:8080",
  codeLength: Number(process.env.CODE_LENGTH) || 7,

  redis: {
    host: process.env.REDIS_HOST || "127.0.0.1",
    port: Number(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
  },

  // How long to let in-flight requests finish on shutdown. Must be a little less
  // than the pod's terminationGracePeriodSeconds so we exit cleanly first.
  shutdownTimeoutMs: Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10_000,
};
