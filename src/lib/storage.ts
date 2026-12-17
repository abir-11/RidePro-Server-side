import { createHash, randomUUID } from "crypto";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import path from "path";
import { env } from "./env";
import { badRequest } from "./errors";

/**
 * Private file storage on the local disk, outside /public. Files are only ever
 * read back through access-controlled route handlers. The storage key is an
 * opaque random path; the original filename is kept only as metadata.
 */

export type FileKind = "image" | "document";

const RULES: Record<FileKind, { mimes: Record<string, string[]> }> = {
  image: { mimes: { "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"], "image/webp": [".webp"] } },
  document: {
    mimes: {
      "image/jpeg": [".jpg", ".jpeg"],
      "image/png": [".png"],
      "image/webp": [".webp"],
      "application/pdf": [".pdf"],
    },
  },
};

/** Detects the real file type from its first bytes (magic numbers). */
export function sniffMime(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  return null;
}

export type ValidatedFile = { buffer: Buffer; mime: string; ext: string; originalName: string; size: number; sha256: string };

/** Validates size, extension, declared MIME type and actual content signature. */
export async function validateUpload(file: File, kind: FileKind, maxBytes = env.maxUploadBytes): Promise<ValidatedFile> {
  if (!file || typeof file.arrayBuffer !== "function") throw badRequest("No file was uploaded.");
  if (file.size === 0) throw badRequest("The uploaded file is empty.");
  if (file.size > maxBytes) throw badRequest(`Files must be ${Math.round(maxBytes / 1024 / 1024)} MB or smaller.`);

  const originalName = path.basename(file.name || "upload").replace(/[^\w.\- ]+/g, "_").slice(0, 120);
  const ext = path.extname(originalName).toLowerCase();
  const allowed = RULES[kind].mimes;
  const declared = (file.type || "").toLowerCase();
  if (!allowed[declared]) throw badRequest(`File type ${declared || "unknown"} is not allowed.`);
  if (!allowed[declared]!.includes(ext)) throw badRequest("The file extension does not match its type.");

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length > maxBytes) throw badRequest("File is too large.");
  const actual = sniffMime(buffer);
  if (actual !== declared) throw badRequest("The file content does not match its declared type.");

  return { buffer, mime: actual, ext, originalName, size: buffer.length, sha256: createHash("sha256").update(buffer).digest("hex") };
}

function root() {
  return path.resolve(process.cwd(), env.storageDir);
}

function resolveKey(key: string) {
  if (!/^[a-z0-9-]+\/[a-f0-9-]{36}\.[a-z]{3,4}$/.test(key)) throw badRequest("Invalid storage key.");
  const full = path.resolve(root(), key);
  if (!full.startsWith(root() + path.sep)) throw badRequest("Invalid storage key.");
  return full;
}

export async function saveFile(folder: "documents" | "avatars" | "payment-assets" | "course-images", file: ValidatedFile) {
  const key = `${folder}/${randomUUID()}${file.ext === ".jpeg" ? ".jpg" : file.ext}`;
  const full = resolveKey(key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, file.buffer, { mode: 0o600 });
  return key;
}

export async function readStoredFile(key: string) {
  return readFile(resolveKey(key));
}

export async function deleteStoredFile(key: string) {
  try {
    await unlink(resolveKey(key));
  } catch {
    /* already gone */
  }
}

export async function copyStoredFile(key: string, folder: "avatars") {
  const buf = await readStoredFile(key);
  const ext = path.extname(key);
  const newKey = `${folder}/${randomUUID()}${ext}`;
  const full = resolveKey(newKey);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, buf, { mode: 0o600 });
  return newKey;
}

export function mimeForKey(key: string) {
  const ext = path.extname(key).toLowerCase();
  return { ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".pdf": "application/pdf" }[ext] ?? "application/octet-stream";
}
