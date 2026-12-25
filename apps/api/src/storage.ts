import fs from "fs";
import path from "path";

// Anchor uploads to apps/api/uploads regardless of the working directory
// used to launch the API server or the background worker.
export const API_ROOT = path.resolve(__dirname, "..");
export const UPLOAD_DIR = path.join(API_ROOT, "uploads");

export interface StorageAdapter {
  save(storagePath: string, data: Buffer): Promise<void>;
  read(storagePath: string): Promise<Buffer>;
  remove(storagePath: string): Promise<void>;
}

export function resolveStoragePath(storagePath: string) {
  const resolved = path.resolve(API_ROOT, storagePath);
  const relative = path.relative(UPLOAD_DIR, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Invalid document storage path");
  }
  return resolved;
}

class LocalStorageAdapter implements StorageAdapter {
  async save(storagePath: string, data: Buffer): Promise<void> {
    const resolved = resolveStoragePath(storagePath);
    await fs.promises.mkdir(path.dirname(resolved), { recursive: true });
    await fs.promises.writeFile(resolved, data);
  }

  async read(storagePath: string): Promise<Buffer> {
    return fs.promises.readFile(resolveStoragePath(storagePath));
  }

  async remove(storagePath: string): Promise<void> {
    try {
      await fs.promises.unlink(resolveStoragePath(storagePath));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
  }
}

const localStorage = new LocalStorageAdapter();

/**
 * Returns the active document storage backend.
 * Defaults to local disk; swap this factory for an S3/R2 adapter in production.
 */
export function getStorageAdapter(): StorageAdapter {
  return localStorage;
}
