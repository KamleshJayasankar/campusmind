import { Router } from "express";
import { pool } from "../../db";
import { requireAuth, requireRole } from "../../middleware/auth";
import { NOT_FOUND_ANSWER } from "../chat/chat.service";

export const analyticsRouter = Router();

analyticsRouter.get("/", requireAuth, requireRole("admin"), async (_req, res) => {
  const [counts, docsByDept, recentUnanswered, recentNegative] = await Promise.all([
    pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM users) AS total_users,
         (SELECT COUNT(*)::int FROM documents) AS total_documents,
         (SELECT COUNT(*)::int FROM documents WHERE status = 'ready') AS ready_documents,
         (SELECT COUNT(*)::int FROM documents WHERE status = 'failed') AS failed_documents,
         (SELECT COUNT(*)::int FROM chats) AS total_chats,
         (SELECT COUNT(*)::int FROM messages WHERE role = 'assistant') AS total_questions,
         (SELECT COUNT(*)::int FROM messages WHERE role = 'assistant' AND content = $1) AS refused_answers,
         (SELECT COUNT(*)::int FROM messages WHERE role = 'assistant' AND feedback = 1) AS feedback_helpful,
         (SELECT COUNT(*)::int FROM messages WHERE role = 'assistant' AND feedback = -1) AS feedback_not_helpful`,
      [NOT_FOUND_ANSWER]
    ),
    pool.query(
      `SELECT
         dep.name,
         dep.slug,
         COUNT(d.id)::int AS total_count,
         COUNT(d.id) FILTER (WHERE d.status = 'ready')::int AS ready_count,
         COUNT(d.id) FILTER (WHERE d.status = 'failed')::int AS failed_count
       FROM departments dep
       LEFT JOIN documents d ON d.department_id = dep.id
       GROUP BY dep.id, dep.name, dep.slug
       ORDER BY dep.name`
    ),
    pool.query(
      `SELECT
         m.id,
         COALESCE(
           (
             SELECT u.content
             FROM messages u
             WHERE u.chat_id = m.chat_id
               AND u.role = 'user'
               AND (u.created_at < m.created_at OR (u.created_at = m.created_at AND u.id < m.id))
             ORDER BY u.created_at DESC, u.id DESC
             LIMIT 1
           ),
           c.title,
           'Unknown question'
         ) AS question,
         dep.name AS department_name,
         m.created_at
       FROM messages m
       JOIN chats c ON c.id = m.chat_id
       LEFT JOIN users usr ON usr.id = c.user_id
       LEFT JOIN departments dep ON dep.id = usr.department_id
       WHERE m.role = 'assistant' AND m.content = $1
       ORDER BY m.created_at DESC
       LIMIT 15`,
      [NOT_FOUND_ANSWER]
    ),
    pool.query(
      `SELECT
         m.id,
         COALESCE(
           (
             SELECT u.content
             FROM messages u
             WHERE u.chat_id = m.chat_id
               AND u.role = 'user'
               AND (u.created_at < m.created_at OR (u.created_at = m.created_at AND u.id < m.id))
             ORDER BY u.created_at DESC, u.id DESC
             LIMIT 1
           ),
           c.title,
           'Unknown question'
         ) AS question,
         LEFT(m.content, 200) AS answer_snippet,
         dep.name AS department_name,
         m.created_at
       FROM messages m
       JOIN chats c ON c.id = m.chat_id
       LEFT JOIN users usr ON usr.id = c.user_id
       LEFT JOIN departments dep ON dep.id = usr.department_id
       WHERE m.role = 'assistant' AND m.feedback = -1
       ORDER BY m.created_at DESC
       LIMIT 15`
    ),
  ]);

  const row = counts.rows[0];
  const totalQuestions = Number(row.total_questions);
  const refusedAnswers = Number(row.refused_answers);

  return res.json({
    overview: {
      totalUsers: Number(row.total_users),
      totalDocuments: Number(row.total_documents),
      readyDocuments: Number(row.ready_documents),
      failedDocuments: Number(row.failed_documents),
      totalChats: Number(row.total_chats),
      totalQuestions,
      refusedAnswers,
      refusalRate: totalQuestions > 0 ? Number((refusedAnswers / totalQuestions).toFixed(3)) : 0,
      feedbackHelpful: Number(row.feedback_helpful),
      feedbackNotHelpful: Number(row.feedback_not_helpful),
    },
    documentsByDepartment: docsByDept.rows.map((r) => ({
      name: r.name as string,
      slug: r.slug as string,
      count: Number(r.total_count),
      readyCount: Number(r.ready_count),
      failedCount: Number(r.failed_count),
    })),
    recentUnanswered: recentUnanswered.rows,
    recentNegativeFeedback: recentNegative.rows,
  });
});
