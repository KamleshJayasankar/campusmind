import { Redis } from "ioredis";

export const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
  maxRetriesPerRequest: 1,
});

redis.on("error", (err) => console.error("Redis error:", err.message));

// Seed docs:version with the current timestamp if absent so a Redis restart/flush
// never resets the version to "0" and collides with older cached keys.
const BUMP_VERSION_SCRIPT = `
local cur = redis.call("GET", KEYS[1])
if not cur then
  redis.call("SET", KEYS[1], ARGV[1])
  return ARGV[1]
end
return redis.call("INCR", KEYS[1])
`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// If Redis is briefly unavailable during a document change, retry in the background
// (even in a separate worker process that never serves getDocsVersion calls).
let pendingVersionBump = false;
let retryTimer: NodeJS.Timeout | null = null;

function scheduleRetryBump() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (pendingVersionBump) {
      bumpDocsVersion().catch(() => {});
    }
  }, 5_000);
  retryTimer.unref();
}

export async function bumpDocsVersion() {
  const attempts = 3;
  for (let i = 1; i <= attempts; i++) {
    try {
      await redis.eval(BUMP_VERSION_SCRIPT, 1, "docs:version", String(Date.now()));
      pendingVersionBump = false;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      return;
    } catch (err) {
      if (i < attempts) {
        await sleep(200 * i);
        continue;
      }
      pendingVersionBump = true;
      scheduleRetryBump();
      console.error("Could not bump docs version:", err);
    }
  }
}

export async function getDocsVersion(): Promise<string | null> {
  try {
    if (pendingVersionBump) {
      const bumped = await redis.eval(BUMP_VERSION_SCRIPT, 1, "docs:version", String(Date.now()));
      pendingVersionBump = false;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      return String(bumped);
    }
    const existing = await redis.get("docs:version");
    if (existing !== null) return existing;
    const seed = String(Date.now());
    await redis.set("docs:version", seed, "NX");
    return (await redis.get("docs:version")) ?? seed;
  } catch {
    return null;
  }
}
