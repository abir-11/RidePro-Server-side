import { createHash, randomUUID } from "crypto";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import path from "path";
import { prisma } from "~/config/database";
import { env } from "~/config/env";
import { badRequest } from "./errors";
import { empty, file, type Reply } from "./http";

/**
 * Private file storage: the local disk, outside /public, or PostgreSQL (STORAGE_DRIVER=database).
 * Files are only ever read back through access-controlled route handlers. The storage key is an
 * opaque random path; the original filename is kept only as metadata.
 */

export type FileKind = "image" | "document";

const RULES: Record<FileKind, { mimes: Record<string, string[]> }> = {
  image: { mimes: { "image/jpeg": [".jpg", ".jpeg"], "image/png": [".png"], "image/webp": [".webp"] } },
  document: {
    mimes: {
      "image/jpeg": [".jpg", ".jpeg"],
      "image/png": [".png"],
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

export type Folder = "documents" | "avatars" | "payment-assets" | "course-images" | "bike-images";

async function put(key: string, data: Buffer) {
  const full = resolveKey(key);
  if (env.storageDriver === "database") {
    await prisma.storedFile.create({ data: { key, data: new Uint8Array(data) } });
    return;
  }
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data, { mode: 0o600 });
}

export async function saveFile(folder: Folder, file: ValidatedFile) {
  const key = `${folder}/${randomUUID()}${file.ext === ".jpeg" ? ".jpg" : file.ext}`;
  await put(key, file.buffer);
  return key;
}

export async function readStoredFile(key: string): Promise<Buffer> {
  const full = resolveKey(key);
  if (env.storageDriver !== "database") return readFile(full);
  const row = await prisma.storedFile.findUnique({ where: { key } });
  if (!row) throw new Error("Stored file not found.");
  return Buffer.from(row.data);
}

export async function deleteStoredFile(key: string) {
  try {
    const full = resolveKey(key);
    if (env.storageDriver === "database") await prisma.storedFile.deleteMany({ where: { key } });
    else await unlink(full);
  } catch {
    /* already gone */
  }
}

export async function copyStoredFile(key: string, folder: "avatars") {
  const newKey = `${folder}/${randomUUID()}${path.extname(key)}`;
  await put(newKey, await readStoredFile(key));
  return newKey;
}

export function mimeForKey(key: string) {
  const ext = path.extname(key).toLowerCase();
  return { ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".pdf": "application/pdf" }[ext] ?? "application/octet-stream";
}

/**
 * Answers with a stored image that anybody may see. Only keys in the given folder are ever served, so a
 * wrong key cannot expose a private document. Anything else is an empty 404.
 */
export async function publicImage(key: string | null | undefined, folder: Folder, cacheControl: string): Promise<Reply> {
  const missing = empty(404, cacheControl === "no-store" ? { "Cache-Control": "no-store" } : undefined);
  if (!key?.startsWith(`${folder}/`)) return missing;
  try {
    return file(await readStoredFile(key), mimeForKey(key), { "Cache-Control": cacheControl });
  } catch {
    return missing;
  }
}
