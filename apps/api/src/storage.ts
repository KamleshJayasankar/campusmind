import path from "path";

// Anchor uploads to apps/api/uploads regardless of the working directory
// used to launch the API server or the background worker.
export const API_ROOT = path.resolve(__dirname, "..");
export const UPLOAD_DIR = path.join(API_ROOT, "uploads");

export function resolveStoragePath(storagePath: string) {
  const resolved = path.resolve(API_ROOT, storagePath);
  const relative = path.relative(UPLOAD_DIR, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Invalid document storage path");
  }
  return resolved;
}
