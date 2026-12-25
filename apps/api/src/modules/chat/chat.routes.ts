import { Router } from "express";
import { z } from "zod";
import { pool } from "../../db";
import { requireAuth } from "../../middleware/auth";
import { rateLimit } from "../../middleware/rateLimit";
import {
  answerQuestion,
  HttpError,
  prepareStreamTurn,
  streamAnswerQuestion,
} from "./chat.service";

export const chatRouter = Router();

const askSchema = z.object({
  question: z.string().trim().min(3).max(1000),
  chatId: z.string().uuid().optional(),
});

const validateAsk = (req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => {
  const parsed = askSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten().fieldErrors });
  }
  req.body = parsed.data;
  next();
};

chatRouter.post(
  "/",
  requireAuth,
  validateAsk,
  rateLimit({ name: "chat-minute", limit: 10, windowSeconds: 60 }),
  rateLimit({ name: "chat-day", limit: 100, windowSeconds: 86400 }),
  async (req, res) => {
    const { question, chatId } = req.body as z.infer<typeof askSchema>;
    try {
      const result = await answerQuestion(req.user!, question, chatId);
      return res.json(result);
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  }
);

chatRouter.post(
  "/stream",
  requireAuth,
  validateAsk,
  rateLimit({ name: "chat-minute", limit: 10, windowSeconds: 60 }),
  rateLimit({ name: "chat-day", limit: 100, windowSeconds: 86400 }),
  async (req, res) => {
    const { question, chatId } = req.body as z.infer<typeof askSchema>;
    let history;
    try {
      history = await prepareStreamTurn(req.user!, chatId);
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    let closed = false;
    res.on("close", () => {
      closed = true;
    });

    const emit = (payload: { event: string; data: unknown }) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${payload.event}\ndata: ${JSON.stringify(payload.data)}\n\n`);
    };

    try {
      await streamAnswerQuestion(req.user!, question, history, emit, chatId);
    } catch (err) {
      console.error("Stream error:", err);
      const message = err instanceof HttpError ? err.message : "Could not generate an answer.";
      emit({ event: "error", data: { message } });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }
);

chatRouter.get("/", requireAuth, async (req, res) => {
  const result = await pool.query(
    "SELECT id, title, created_at FROM chats WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50",
    [req.user!.id]
  );
  return res.json({ chats: result.rows });
});

const feedbackSchema = z.object({
  feedback: z.union([z.literal(1), z.literal(-1), z.null()]),
});

chatRouter.get("/:id", requireAuth, async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    return res.status(400).json({ error: "Invalid chat id" });
  }
  const chat = await pool.query("SELECT id, title FROM chats WHERE id = $1 AND user_id = $2", [
    req.params.id,
    req.user!.id,
  ]);
  if (chat.rowCount === 0) return res.status(404).json({ error: "Chat not found" });
  const messages = await pool.query(
    "SELECT id, role, content, sources, feedback, created_at FROM messages WHERE chat_id = $1 ORDER BY created_at, id",
    [req.params.id]
  );
  return res.json({ chat: chat.rows[0], messages: messages.rows });
});

chatRouter.patch("/:id/messages/:messageId/feedback", requireAuth, async (req, res) => {
  if (
    !z.string().uuid().safeParse(req.params.id).success ||
    !z.string().uuid().safeParse(req.params.messageId).success
  ) {
    return res.status(400).json({ error: "Invalid chat or message id" });
  }
  const parsed = feedbackSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Feedback must be 1, -1, or null" });
  }

  const updated = await pool.query(
    `UPDATE messages m
     SET feedback = $1
     FROM chats c
     WHERE m.id = $2
       AND m.chat_id = $3
       AND m.role = 'assistant'
       AND c.id = m.chat_id
       AND c.user_id = $4
     RETURNING m.id, m.feedback`,
    [parsed.data.feedback, req.params.messageId, req.params.id, req.user!.id]
  );
  if (updated.rowCount === 0) return res.status(404).json({ error: "Message not found" });
  return res.json({ messageId: updated.rows[0].id, feedback: updated.rows[0].feedback });
});
