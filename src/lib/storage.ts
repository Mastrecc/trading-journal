import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
};

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const UPLOADS_ROOT = path.join(process.cwd(), "public", "uploads");

export class UploadValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadValidationError";
  }
}

export async function saveUploadedImage(file: File): Promise<{
  filePath: string;
  mimeType: string;
  size: number;
}> {
  const ext = ALLOWED_MIME_TO_EXT[file.type];
  if (!ext) {
    throw new UploadValidationError(
      `Unsupported image format (${file.type || "unknown"}). Allowed: PNG, JPEG, WebP.`
    );
  }

  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new UploadValidationError(
      `Image size must be between 1 byte and ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`
    );
  }

  const now = new Date();
  const monthFolder = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const targetDir = path.join(UPLOADS_ROOT, monthFolder);
  await fs.mkdir(targetDir, { recursive: true });

  const fileName = `${crypto.randomUUID()}.${ext}`;
  const fullPath = path.join(targetDir, fileName);
  const buffer = Buffer.from(await file.arrayBuffer());
  await fs.writeFile(fullPath, buffer);

  return {
    filePath: `/uploads/${monthFolder}/${fileName}`,
    mimeType: file.type,
    size: file.size,
  };
}

export async function deleteUploadedFile(publicPath: string): Promise<void> {
  if (!publicPath.startsWith("/uploads/")) {
    return;
  }
  const relative = publicPath.replace(/^\/uploads\//, "");
  const resolved = path.resolve(UPLOADS_ROOT, relative);
  if (!resolved.startsWith(UPLOADS_ROOT)) {
    return;
  }
  try {
    await fs.unlink(resolved);
  } catch {
    // Ignore missing files on disk
  }
}
