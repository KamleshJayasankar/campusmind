import crypto from "crypto";
import { pool } from "../../db";
import { getDocsVersion, redis } from "../../cache";
import { AuthUser } from "../../middleware/auth";
import { getEmbeddingProvider } from "../../ai/embeddings";
import { ConversationTurn, generateAnswer, getGenerationProvider } from "../../ai/generation";

const TOP_K = 5;
const MAX_HISTORY_MESSAGES = 4;
const rawMinScore = Number(process.env.MIN_SCORE);
export const MIN_SCORE =
  process.env.MIN_SCORE !== undefined && process.env.MIN_SCORE.trim() !== "" && Number.isFinite(rawMinScore)
    ? rawMinScore
    : 0.55;
const CACHE_TTL_SECONDS = 6 * 60 * 60;
export const NOT_FOUND_ANSWER = "I couldn't find this in the uploaded documents.";

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type RetrievedChunk = {
  documentId: string;
  title: string;
  page: number | null;
  content: string;
  score: number;
};

export type Source = {
  index: number;
  documentId: string;
  title: string;
  page: number | null;
  score: number;
  snippet: string;
};

type CachedAnswer = { answer: string; sources: Source[] };

export type StreamEvent =
  | { event: "status"; data: { stage: "retrieving" | "generating" } }
  | { event: "token"; data: { text: string } }
  | { event: "done"; data: { chatId: string; messageId: string; answer: string; sources: Source[] } }
  | { event: "error"; data: { message: string } };

function buildSourcesFromAnswer(answer: string, relevant: RetrievedChunk[]): Source[] {
  const sources: Source[] = relevant.map((c, i) => ({
    index: i + 1,
    documentId: c.documentId,
    title: c.title,
    page: c.page,
    score: Number(c.score.toFixed(3)),
    snippet: c.content.slice(0, 200),
  }));

  const normalizedRefusal = answer
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .trim()
    .replace(/^["']+|["'.\s]+$/g, "");
  const isPureRefusal =
    normalizedRefusal === "i couldn't find this in the uploaded documents" ||
    normalizedRefusal === "couldn't find this in the uploaded documents";

  const cited = new Set(
    [...answer.matchAll(/\[([\d,\s]+)\]/g)].flatMap((m) => m[1].split(",").map((n) => Number(n.trim())))
  );

  if (isPureRefusal && cited.size === 0) return [];
  return sources.filter((s) => cited.has(s.index));
}

async function assertChatOwnership(chatId: string, userId: string) {
  const own = await pool.query("SELECT 1 FROM chats WHERE id = $1 AND user_id = $2", [chatId, userId]);
  if (own.rowCount === 0) throw new HttpError(404, "Chat not found");
}

async function loadRecentHistory(chatId: string): Promise<ConversationTurn[]> {
  const res = await pool.query(
    `SELECT role, content
     FROM (
       SELECT role, content, created_at, id
       FROM messages
       WHERE chat_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2
     ) recent
     ORDER BY created_at ASC, id ASC`,
    [chatId, MAX_HISTORY_MESSAGES]
  );
  return res.rows.map((r) => ({
    role: r.role as "user" | "assistant",
    content: r.content as string,
  }));
}

async function saveConversationTurn(
  userId: string,
  question: string,
  answer: string,
  sources: Source[],
  chatId?: string
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let id = chatId;
    if (!id) {
      const created = await client.query(
        "INSERT INTO chats (user_id, title) VALUES ($1, $2) RETURNING id",
        [userId, question.slice(0, 60)]
      );
      id = created.rows[0].id as string;
    }
    await client.query(
      "INSERT INTO messages (chat_id, role, content, created_at) VALUES ($1, 'user', $2, clock_timestamp())",
      [id, question]
    );
    const saved = await client.query(
      "INSERT INTO messages (chat_id, role, content, sources, created_at) VALUES ($1, 'assistant', $2, $3::jsonb, clock_timestamp()) RETURNING id",
      [id, answer, JSON.stringify(sources)]
    );
    await client.query("COMMIT");
    return { chatId: id, messageId: saved.rows[0].id as string, answer, sources };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function retrieve(question: string, departmentId: string | null): Promise<RetrievedChunk[]> {
  const provider = getEmbeddingProvider();
  const queryEmbedding = await provider.embedQuery(question);
  const result = await pool.query(
    `SELECT d.id AS document_id, d.title, c.page_number, c.content,
            1 - (c.embedding <=> $1::vector) AS score
     FROM chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE d.status = 'ready'
       AND c.embedding_model = $4
       AND (d.department_id = $2 OR d.visibility = 'college')
     ORDER BY c.embedding <=> $1::vector
     LIMIT $3`,
    [JSON.stringify(queryEmbedding), departmentId, TOP_K, provider.model]
  );
  return result.rows.map((r) => ({
    documentId: r.document_id,
    title: r.title,
    page: r.page_number,
    content: r.content,
    score: Number(r.score),
  }));
}

export async function answerFromChunks(
  question: string,
  chunks: RetrievedChunk[],
  history: ConversationTurn[] = []
): Promise<CachedAnswer> {
  if (chunks.length === 0 || !Number.isFinite(chunks[0].score) || chunks[0].score < MIN_SCORE) {
    return { answer: NOT_FOUND_ANSWER, sources: [] };
  }

  const relevant = chunks.filter((c) => c.score >= MIN_SCORE);
  const answer = await generateAnswer(
    question,
    relevant.map((c, i) => ({ index: i + 1, title: c.title, page: c.page, content: c.content })),
    history
  );
  return { answer, sources: buildSourcesFromAnswer(answer, relevant) };
}

async function resolveSearchQuery(question: string, history: ConversationTurn[]): Promise<string> {
  if (history.length === 0) return question;
  try {
    const provider = getGenerationProvider();
    if (!provider.rewriteQuery) return question;
    return await provider.rewriteQuery(question, history);
  } catch {
    return question;
  }
}

async function generateWithSources(
  question: string,
  departmentId: string | null,
  history: ConversationTurn[] = []
): Promise<CachedAnswer> {
  const searchQuery = await resolveSearchQuery(question, history);
  const chunks = await retrieve(searchQuery, departmentId);
  console.log("retrieval scores:", chunks.map((c) => c.score.toFixed(3)).join(", ") || "none");
  return answerFromChunks(question, chunks, history);
}

// The cache key includes a "docs version" that changes whenever a document is
// (re)processed, plus model/threshold settings so config changes never serve stale answers.
async function getCacheKey(question: string, departmentId: string | null) {
  const version = await getDocsVersion();
  if (version === null) return null;
  const normalized = question.toLowerCase().replace(/\s+/g, " ").trim();
  const embedModel = process.env.EMBEDDING_MODEL ?? "gemini-embedding-001";
  const genModel = process.env.GENERATION_MODEL ?? "gemini-3.1-flash-lite";
  const hash = crypto
    .createHash("sha1")
    .update(`${embedModel}|${genModel}|${MIN_SCORE}|${normalized}`)
    .digest("hex");
  return `ans:${departmentId ?? "none"}:${version}:${hash}`;
}

export async function answerQuestion(user: AuthUser, question: string, chatId?: string) {
  if (chatId) await assertChatOwnership(chatId, user.id);

  const history = chatId ? await loadRecentHistory(chatId) : [];
  const cacheKey = history.length === 0 ? await getCacheKey(question, user.departmentId) : null;
  let result: CachedAnswer | null = null;
  if (cacheKey) {
    try {
      const hit = await redis.get(cacheKey);
      if (hit) {
        result = JSON.parse(hit) as CachedAnswer;
        console.log("cache hit");
      }
    } catch {
      result = null;
    }
  }

  if (!result) {
    result = await generateWithSources(question, user.departmentId, history);
    if (cacheKey) {
      redis.set(cacheKey, JSON.stringify(result), "EX", CACHE_TTL_SECONDS).catch(() => {});
    }
  }

  return saveConversationTurn(user.id, question, result.answer, result.sources, chatId);
}

export async function prepareStreamTurn(user: AuthUser, chatId?: string) {
  if (chatId) await assertChatOwnership(chatId, user.id);
  return chatId ? loadRecentHistory(chatId) : [];
}

export async function streamAnswerQuestion(
  user: AuthUser,
  question: string,
  history: ConversationTurn[],
  emit: (event: StreamEvent) => void,
  chatId?: string
) {
  const cacheKey = history.length === 0 ? await getCacheKey(question, user.departmentId) : null;
  if (cacheKey) {
    try {
      const hit = await redis.get(cacheKey);
      if (hit) {
        const cached = JSON.parse(hit) as CachedAnswer;
        console.log("cache hit (stream)");
        emit({ event: "token", data: { text: cached.answer } });
        const saved = await saveConversationTurn(user.id, question, cached.answer, cached.sources, chatId);
        emit({ event: "done", data: saved });
        return;
      }
    } catch {
      // Fail open on Redis errors.
    }
  }

  emit({ event: "status", data: { stage: "retrieving" } });
  const searchQuery = await resolveSearchQuery(question, history);
  const chunks = await retrieve(searchQuery, user.departmentId);
  console.log("retrieval scores (stream):", chunks.map((c) => c.score.toFixed(3)).join(", ") || "none");

  if (chunks.length === 0 || !Number.isFinite(chunks[0].score) || chunks[0].score < MIN_SCORE) {
    const refusal: CachedAnswer = { answer: NOT_FOUND_ANSWER, sources: [] };
    if (cacheKey) {
      redis.set(cacheKey, JSON.stringify(refusal), "EX", CACHE_TTL_SECONDS).catch(() => {});
    }
    emit({ event: "token", data: { text: refusal.answer } });
    const saved = await saveConversationTurn(user.id, question, refusal.answer, [], chatId);
    emit({ event: "done", data: saved });
    return;
  }

  const relevant = chunks.filter((c) => c.score >= MIN_SCORE);
  const context = relevant.map((c, i) => ({
    index: i + 1,
    title: c.title,
    page: c.page,
    content: c.content,
  }));

  emit({ event: "status", data: { stage: "generating" } });

  let answer = "";
  const provider = getGenerationProvider();
  if (provider.streamAnswer) {
    for await (const delta of provider.streamAnswer(question, context, history)) {
      answer += delta;
      emit({ event: "token", data: { text: delta } });
    }
    answer = answer.trim();
    if (!answer) throw new Error("The model returned an empty answer");
  } else {
    answer = await generateAnswer(question, context, history);
    emit({ event: "token", data: { text: answer } });
  }

  const result: CachedAnswer = {
    answer,
    sources: buildSourcesFromAnswer(answer, relevant),
  };
  if (cacheKey) {
    redis.set(cacheKey, JSON.stringify(result), "EX", CACHE_TTL_SECONDS).catch(() => {});
  }
  const saved = await saveConversationTurn(user.id, question, result.answer, result.sources, chatId);
  emit({ event: "done", data: saved });
}
