import "dotenv/config";
import type { Worker } from "bullmq";
import { app } from "./app";
import { pool } from "./db";
import { redis } from "./cache";
import { ingestionQueue } from "./queue/ingestion.queue";

if (!process.env.JWT_SECRET || !process.env.DATABASE_URL || !process.env.GEMINI_API_KEY) {
  throw new Error("JWT_SECRET, DATABASE_URL and GEMINI_API_KEY must be set");
}

const port = Number(process.env.PORT) || 4000;
const server = app.listen(port, () => console.log(`API running on port ${port}`));

// On free hosting there is no separate worker service, so the same process can run it.
let worker: Worker | undefined;
if (process.env.RUN_WORKER === "true") {
  worker = (require("./worker") as { worker: Worker }).worker;
}

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceExit = setTimeout(() => {
    console.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  server.close(async () => {
    await worker?.close().catch((err) => console.error("Worker shutdown error:", err));
    await ingestionQueue.close().catch((err) => console.error("Queue shutdown error:", err));
    await pool.end().catch(() => {});
    redis.disconnect();
    process.exit(0);
  });
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
