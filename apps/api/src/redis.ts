const url = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
const dbIndex = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : NaN;

export const redisConnection = {
  host: url.hostname,
  port: Number(url.port || 6379),
  username: url.username ? decodeURIComponent(url.username) : undefined,
  password: url.password ? decodeURIComponent(url.password) : undefined,
  ...(Number.isInteger(dbIndex) && dbIndex >= 0 ? { db: dbIndex } : {}),
  ...(url.protocol === "rediss:" ? { tls: {} } : {}),
};
