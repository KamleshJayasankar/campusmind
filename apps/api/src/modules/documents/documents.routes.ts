import { Router } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { z } from "zod";
import { pool } from "../../db";
import { bumpDocsVersion } from "../../cache";
import { AuthUser, requireAuth, requireRole } from "../../middleware/auth";
import { rateLimit } from "../../middleware/rateLimit";
import { enqueueIngestion } from "../../queue/ingestion.queue";
import { resolveStoragePath, UPLOAD_DIR } from "../../storage";

export const documentsRouter = Router();

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, _file, cb) => cb(null, `${crypto.randomUUID()}.pdf`),
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    cb(null, file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf")),
});

async function isPdfFile(filePath: string): Promise<boolean> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const header = Buffer.alloc(5);
    const { bytesRead } = await handle.read(header, 0, 5, 0);
    return bytesRead === 5 && header.toString("ascii") === "%PDF-";
  } finally {
    await handle.close();
  }
}

const STALE_PROCESSING_MINUTES = 15;
const idSchema = z.string().uuid();
const renameSchema = z.object({ title: z.string().trim().min(1).max(200) });
const uploadSchema = z.object({
  title: z.string().trim().max(200).optional(),
  visibility: z.enum(["department", "college"]).optional(),
});

// Admins can manage every document; faculty only the ones they uploaded.
// Anything else is reported as "not found" so other people's documents are not revealed.
async function findManageableDocument(id: string, user: AuthUser) {
  const result = await pool.query(
    `SELECT id, status, storage_path, uploaded_by,
            (created_at < now() - ($2 * interval '1 minute')) AS is_stale
     FROM documents
     WHERE id = $1`,
    [id, STALE_PROCESSING_MINUTES]
  );
  const doc = result.rows[0];
  if (!doc) return null;
  if (user.role !== "admin" && doc.uploaded_by !== user.id) return null;
  return doc as {
    id: string;
    status: string;
    storage_path: string;
    uploaded_by: string | null;
    is_stale: boolean;
  };
}

documentsRouter.post(
  "/",
  requireAuth,
  requireRole("faculty", "admin"),
  rateLimit({ name: "doc-upload", limit: 20, windowSeconds: 60 }),
  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.message });
      next();
    });
  },
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "A PDF file (max 20 MB) is required" });
    }
    let validPdf = false;
    try {
      validPdf = await isPdfFile(req.file.path);
    } catch {
      validPdf = false;
    }
    if (!validPdf) {
      await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      return res.status(400).json({ error: "Only valid PDF files are allowed" });
    }
    if (!req.user!.departmentId) {
      await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      return res.status(400).json({ error: "Your account has no department" });
    }

    const parsedBody = uploadSchema.safeParse({
      title: req.body?.title,
      visibility: req.body?.visibility === undefined || req.body?.visibility === "" ? undefined : req.body.visibility,
    });
    if (!parsedBody.success) {
      await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      return res.status(400).json({ error: parsedBody.error.flatten().fieldErrors });
    }
    const title =
      parsedBody.data.title || req.file.originalname.replace(/\.pdf$/i, "").slice(0, 200);
    const visibility = parsedBody.data.visibility ?? "department";

    let document;
    try {
      const result = await pool.query(
        `INSERT INTO documents (department_id, uploaded_by, title, filename, storage_path, visibility)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, title, filename, visibility, status, created_at`,
        [
          req.user!.departmentId,
          req.user!.id,
          title,
          req.file.originalname,
          path.join("uploads", req.file.filename),
          visibility,
        ]
      );
      document = result.rows[0];
    } catch (err) {
      await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      throw err;
    }

    try {
      await enqueueIngestion(document.id);
    } catch (err) {
      console.error(err);
      await pool.query(
        "UPDATE documents SET status = 'failed', error_message = $2 WHERE id = $1",
        [document.id, "Could not queue for processing"]
      );
      return res.status(503).json({ error: "Upload saved, but processing could not be queued" });
    }

    return res.status(201).json({ document });
  }
);

documentsRouter.get("/", requireAuth, async (req, res) => {
  const user = req.user!;
  const isStaff = user.role === "faculty" || user.role === "admin";
  const result = await pool.query(
    `SELECT id, title, filename, visibility, status, error_message, page_count, created_at,
            COALESCE($2::boolean AND ($3::boolean OR uploaded_by = $4::uuid), false) AS can_manage
     FROM documents
     WHERE department_id = $1 OR visibility = 'college'
     ORDER BY created_at DESC`,
    [user.departmentId, isStaff, user.role === "admin", user.id]
  );
  return res.json({ documents: result.rows });
});

documentsRouter.patch(
  "/:id",
  requireAuth,
  requireRole("faculty", "admin"),
  rateLimit({ name: "doc-manage", limit: 30, windowSeconds: 60 }),
  async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) {
    return res.status(400).json({ error: "Invalid document id" });
  }
  const parsed = renameSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten().fieldErrors });
  }
  const doc = await findManageableDocument(id.data, req.user!);
  if (!doc) return res.status(404).json({ error: "Document not found" });

  const result = await pool.query(
    `UPDATE documents SET title = $2 WHERE id = $1
     RETURNING id, title, filename, visibility, status, error_message, page_count, created_at`,
    [doc.id, parsed.data.title]
  );
  if (result.rowCount === 0) return res.status(404).json({ error: "Document not found" });
  // Cached answers contain the old title in their sources, so retire them.
  await bumpDocsVersion();
  return res.json({ document: { ...result.rows[0], can_manage: true } });
});

documentsRouter.delete(
  "/:id",
  requireAuth,
  requireRole("faculty", "admin"),
  rateLimit({ name: "doc-manage", limit: 30, windowSeconds: 60 }),
  async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) {
    return res.status(400).json({ error: "Invalid document id" });
  }
  const doc = await findManageableDocument(id.data, req.user!);
  if (!doc) return res.status(404).json({ error: "Document not found" });
  if ((doc.status === "uploaded" || doc.status === "processing") && !doc.is_stale) {
    return res.status(409).json({ error: "This document is still being processed. Try again in a minute." });
  }

  // Its chunks are removed automatically (ON DELETE CASCADE).
  // Re-check status atomically so a worker starting ingestion cannot race with DELETE,
  // while still letting users remove documents stuck in processing after a worker crash.
  const deleted = await pool.query(
    `DELETE FROM documents
     WHERE id = $1
       AND (status NOT IN ('uploaded', 'processing') OR created_at < now() - ($2 * interval '1 minute'))
     RETURNING storage_path`,
    [doc.id, STALE_PROCESSING_MINUTES]
  );
  if (deleted.rowCount === 0) {
    const current = await pool.query("SELECT status FROM documents WHERE id = $1", [doc.id]);
    if (current.rowCount === 0) return res.status(404).json({ error: "Document not found" });
    return res.status(409).json({ error: "This document is still being processed. Try again in a minute." });
  }
  try {
    await fs.promises.rm(resolveStoragePath(deleted.rows[0].storage_path), { force: true });
  } catch (err) {
    console.error("Failed to remove document file:", err);
  }
  await bumpDocsVersion();
  return res.status(204).send();
});
