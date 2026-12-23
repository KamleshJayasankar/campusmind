import fs from "fs";
import { PDFParse } from "pdf-parse";
import { pool } from "../db";
import { getEmbeddingProvider } from "../ai/embeddings";
import { chunkPages } from "./chunker";
import { ocrPdf } from "./ocr";
import { bumpDocsVersion } from "../cache";
import { resolveStoragePath } from "../storage";

export async function processDocument(documentId: string) {
  const started = await pool.query(
    `UPDATE documents
     SET status = 'processing', error_message = NULL
     WHERE id = $1
     RETURNING storage_path`,
    [documentId]
  );
  if (started.rowCount === 0) {
    console.warn(`Document ${documentId} no longer exists, skipping ingestion`);
    return;
  }

  try {
    const buffer = await fs.promises.readFile(resolveStoragePath(started.rows[0].storage_path));
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    let pages: { num: number; text: string }[];
    try {
      pages = (await parser.getText()).pages;
    } finally {
      await parser.destroy();
    }

    let chunks = chunkPages(pages);
    const totalExtractedChars = pages.reduce(
      (sum, p) => sum + p.text.replace(/\s+/g, " ").trim().length,
      0
    );
    // Multi-page scanned PDFs often contain a short watermark/header line (e.g. "Scanned with CamScanner")
    // that would produce 1 tiny chunk and wrongly skip OCR. Treat very sparse multi-page PDFs as scanned too.
    const looksScanned =
      chunks.length === 0 || (pages.length >= 2 && totalExtractedChars / pages.length < 40);
    if (looksScanned) {
      console.log(`Little or no text layer in document ${documentId}, trying OCR`);
      try {
        const ocrPages = await ocrPdf(buffer);
        const ocrChunks = chunkPages(ocrPages);
        if (ocrChunks.length > chunks.length) {
          pages = ocrPages;
          chunks = ocrChunks;
        }
      } catch (err) {
        if (chunks.length === 0) throw err;
        console.warn(`OCR fallback failed for sparse document ${documentId}, keeping extracted text:`, err);
      }
    }
    if (chunks.length === 0) throw new Error("No readable text found, even with OCR");

    const provider = getEmbeddingProvider();
    const embeddings = await provider.embedDocuments(chunks.map((c) => c.content));

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM chunks WHERE document_id = $1", [documentId]);
      for (let i = 0; i < chunks.length; i++) {
        await client.query(
          `INSERT INTO chunks (document_id, chunk_index, page_number, content, embedding, embedding_model)
           VALUES ($1, $2, $3, $4, $5::vector, $6)`,
          [documentId, i, chunks[i].pageNumber, chunks[i].content, JSON.stringify(embeddings[i]), provider.model]
        );
      }
      await client.query("UPDATE documents SET status = 'ready', page_count = $2 WHERE id = $1", [documentId, pages.length]);
      await client.query("COMMIT");
      await bumpDocsVersion();
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await pool.query("UPDATE documents SET status = 'failed', error_message = $2 WHERE id = $1", [documentId, message.slice(0, 500)]);
    throw err;
  }
}
