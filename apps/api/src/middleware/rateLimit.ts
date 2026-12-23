import { NextFunction, Request, Response } from "express";
import { redis } from "../cache";

type Options = { name: string; limit: number; windowSeconds: number };

const RATE_LIMIT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if count == 1 or redis.call("TTL", KEYS[1]) == -1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return count
`;

export function rateLimit({ name, limit, windowSeconds }: Options) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const id = req.user?.id ?? req.ip ?? "unknown";
    const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
    const key = `rl:${name}:${id}:${bucket}`;
    try {
      const count = Number(await redis.eval(RATE_LIMIT_SCRIPT, 1, key, windowSeconds));
      if (count > limit) {
        const nowSeconds = Math.floor(Date.now() / 1000);
        const remaining = Math.max(1, windowSeconds - (nowSeconds % windowSeconds));
        res.setHeader("Retry-After", String(remaining));
        return res.status(429).json({ error: "Too many requests. Please slow down and try again shortly." });
      }
    } catch (err) {
      console.error("Rate limiter unavailable, allowing request:", err);
    }
    next();
  };
}
