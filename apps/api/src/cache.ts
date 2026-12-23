import { Redis } from "ioredis";

export const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
  maxRetriesPerRequest: 1,
});

redis.on("error", (err) => console.error("Redis error:", err.message));

// If Redis is briefly unavailable during a document change, remember to bump
// the version once Redis recovers so stale cached answers are never served.
let pendingVersionBump = false;

export async function bumpDocsVersion() {
  try {
    await redis.incr("docs:version");
    pendingVersionBump = false;
  } catch (err) {
    pendingVersionBump = true;
    console.error("Could not bump docs version:", err);
  }
}

export async function getDocsVersion(): Promise<string | null> {
  try {
    if (pendingVersionBump) {
      const bumped = await redis.incr("docs:version");
      pendingVersionBump = false;
      return String(bumped);
    }
    return (await redis.get("docs:version")) ?? "0";
  } catch {
    return null;
  }
}
