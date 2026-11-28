import { gunzipSync, gzipSync } from "node:zlib";
import { readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, gte, lt, lte } from "drizzle-orm";
import { getDb, getLibsqlClient, isTursoConfigured } from "@/server/db/client";
import { libraryBlobChunk } from "@/server/db/schema";
import { errors } from "@/server/http/errors";
import { getImagebedRuntimeConfig } from "@/server/modules/imagebed";
import { uploadToImagebed } from "@/server/modules/imagebed/client";
import { inspectImage, type ImageFormat } from "./image";
import { contentTypeForUpload, resolveUploadPath, writeLocalImage } from "./local";
import { buildOssPublicUrl, getOssConfig, putOssObject } from "./oss";

export const BOOK_FILENAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(txt|epub)$/i;
export const COVER_FILENAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

/** Maximum uncompressed book size (50 MB). */
export const MAX_BOOK_BYTES = 50 * 1024 * 1024;
/** Cover images are deliberately capped lower than general image uploads (5 MB). */
export const MAX_COVER_BYTES = 5 * 1024 * 1024;
/** Fixed 1 MB uncompressed slice size — well below Vercel's 4.5 MB request/response limit. */
export const BOOK_CHUNK_BYTES = 1024 * 1024;
/** Max bytes returned per HTTP Range slice (3 MB). */
const MAX_RANGE_SLICE_BYTES = 3 * 1024 * 1024;
/** Uncommitted orphan upload chunks expire after 2 hours. */
const ORPHAN_TTL_MS = 2 * 60 * 60 * 1000;

const COVER_FORMATS: ReadonlySet<ImageFormat> = new Set(["jpeg", "png", "webp"]);

let blobTableEnsured = false;
let blobTableEnsuring: Promise<void> | null = null;
let lastOrphanGcAt = 0;

export function resetLibraryBlobTableEnsuredForTest(): void {
  blobTableEnsured = false;
  blobTableEnsuring = null;
  lastOrphanGcAt = 0;
}

export async function ensureLibraryBlobTable(): Promise<void> {
  if (isTursoConfigured() && !blobTableEnsured) {
    if (!blobTableEnsuring) {
      blobTableEnsuring = (async () => {
        const client = getLibsqlClient();
        await client.batch(
          [
            `CREATE TABLE IF NOT EXISTS "library_blob_chunk" (
              "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
              "blob_key" TEXT NOT NULL,
              "chunk_index" INTEGER NOT NULL,
              "byte_offset" INTEGER NOT NULL DEFAULT 0,
              "byte_length" INTEGER NOT NULL DEFAULT 0,
              "total_bytes" INTEGER NOT NULL DEFAULT 0,
              "encoding" TEXT NOT NULL DEFAULT 'raw',
              "content_type" TEXT NOT NULL DEFAULT 'application/octet-stream',
              "data_b64" TEXT NOT NULL,
              "committed" INTEGER NOT NULL DEFAULT 0,
              "created_at" INTEGER NOT NULL
            )`,
            'CREATE UNIQUE INDEX IF NOT EXISTS "idx_library_blob_key_chunk" ON "library_blob_chunk" ("blob_key", "chunk_index")',
            'CREATE INDEX IF NOT EXISTS "idx_library_blob_committed_created" ON "library_blob_chunk" ("committed", "created_at")',
            {
              sql: 'INSERT OR IGNORE INTO "__migrations" ("filename", "applied_at") VALUES (?, ?)',
              args: ["0032_library_blob_chunks.sql", Date.now()],
            },
          ],
          "write",
        );
        blobTableEnsured = true;
      })().finally(() => {
        blobTableEnsuring = null;
      });
    }
    await blobTableEnsuring;
  }

  const now = Date.now();
  if (now - lastOrphanGcAt > 10 * 60 * 1000) {
    lastOrphanGcAt = now;
    try {
      await getDb()
        .delete(libraryBlobChunk)
        .where(
          and(
            eq(libraryBlobChunk.committed, 0),
            lt(libraryBlobChunk.createdAt, now - ORPHAN_TTL_MS),
          ),
        );
    } catch {
      // Ignore background GC failure (e.g. unit tests without DB setup).
    }
  }
}

export function isBookUpload(segments: string[]): boolean {
  return segments.length === 2 && segments[0] === "books" && BOOK_FILENAME.test(segments[1]);
}

export function isCoverUpload(segments: string[]): boolean {
  return segments.length === 2 && segments[0] === "covers" && COVER_FILENAME.test(segments[1]);
}

export function bookContentType(filename: string): string {
  return filename.toLowerCase().endsWith(".txt")
    ? "text/plain; charset=utf-8"
    : "application/epub+zip";
}

/** Validate a cover via the shared magic-byte inspector, then apply cover-specific limits. */
export function inspectCover(buffer: Buffer, declaredType?: string | null) {
  if (!buffer.length) throw errors.badRequest("封面图片为空");
  if (buffer.length > MAX_COVER_BYTES) throw errors.payloadTooLarge("封面图片不能超过 5MB");
  const image = inspectImage(buffer, declaredType);
  if (!COVER_FORMATS.has(image.format)) {
    throw errors.unsupportedMediaType("封面仅支持 JPG/PNG/WebP");
  }
  return image;
}

function encodeChunkPayload(raw: Buffer): { encoding: "raw" | "gzip"; dataB64: string } {
  const compressed = gzipSync(raw, { level: 6 });
  if (compressed.length + 32 < raw.length) {
    return { encoding: "gzip", dataB64: compressed.toString("base64") };
  }
  return { encoding: "raw", dataB64: raw.toString("base64") };
}

function decodeChunkPayload(encoding: string, dataB64: string): Buffer {
  const buf = Buffer.from(dataB64, "base64");
  if (encoding === "gzip") {
    return gunzipSync(buf);
  }
  return buf;
}

/** Upsert a single chunk into `library_blob_chunk`. */
export async function putBlobChunk(input: {
  blobKey: string;
  chunkIndex: number;
  byteOffset: number;
  totalBytes: number;
  contentType: string;
  rawChunk: Buffer;
  committed?: boolean;
}): Promise<void> {
  if (input.rawChunk.length <= 0) {
    throw errors.badRequest("上传分片为空");
  }
  if (input.rawChunk.length > BOOK_CHUNK_BYTES + 128 * 1024) {
    throw errors.payloadTooLarge("单个上传分片不能超过 1MB");
  }
  await ensureLibraryBlobTable();
  const { encoding, dataB64 } = encodeChunkPayload(input.rawChunk);
  const now = Date.now();
  const committedVal = input.committed ? 1 : 0;

  await getDb()
    .insert(libraryBlobChunk)
    .values({
      blobKey: input.blobKey,
      chunkIndex: input.chunkIndex,
      byteOffset: input.byteOffset,
      byteLength: input.rawChunk.length,
      totalBytes: input.totalBytes,
      encoding,
      contentType: input.contentType,
      dataB64,
      committed: committedVal,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [libraryBlobChunk.blobKey, libraryBlobChunk.chunkIndex],
      set: {
        byteOffset: input.byteOffset,
        byteLength: input.rawChunk.length,
        totalBytes: input.totalBytes,
        encoding,
        contentType: input.contentType,
        dataB64,
        committed: committedVal,
        createdAt: now,
      },
    });
}

/** Store a full in-memory buffer as 1 MB committed chunks in `library_blob_chunk`. */
export async function storeBlobInDb(
  blobKey: string,
  bytes: Buffer,
  contentType: string,
): Promise<void> {
  await ensureLibraryBlobTable();
  await deleteBlobFromDb(blobKey);
  const totalBytes = bytes.length;
  let offset = 0;
  let index = 0;
  while (offset < totalBytes) {
    const end = Math.min(totalBytes, offset + BOOK_CHUNK_BYTES);
    const slice = bytes.subarray(offset, end);
    await putBlobChunk({
      blobKey,
      chunkIndex: index,
      byteOffset: offset,
      totalBytes,
      contentType,
      rawChunk: slice,
      committed: true,
    });
    offset = end;
    index += 1;
  }
}

/** Verify all uploaded chunks are contiguous, return first chunk & total size, and mark committed. */
export async function finalizeBlobUpload(
  blobKey: string,
  maxBytes: number,
): Promise<{
  totalBytes: number;
  chunkCount: number;
  contentType: string;
  firstChunk: Buffer;
}> {
  await ensureLibraryBlobTable();
  const db = getDb();
  const metaRows = await db
    .select({
      chunkIndex: libraryBlobChunk.chunkIndex,
      byteOffset: libraryBlobChunk.byteOffset,
      byteLength: libraryBlobChunk.byteLength,
      contentType: libraryBlobChunk.contentType,
    })
    .from(libraryBlobChunk)
    .where(eq(libraryBlobChunk.blobKey, blobKey))
    .orderBy(asc(libraryBlobChunk.chunkIndex));

  if (metaRows.length === 0) {
    throw errors.badRequest("未找到已上传的文件分片，请重新上传");
  }

  let expectedOffset = 0;
  for (let i = 0; i < metaRows.length; i += 1) {
    const row = metaRows[i]!;
    if (row.chunkIndex !== i || row.byteOffset !== expectedOffset || row.byteLength <= 0) {
      throw errors.badRequest(`文件分片不完整或顺序异常（分片 #${i}），请重试`);
    }
    expectedOffset += row.byteLength;
    if (expectedOffset > maxBytes) {
      await deleteBlobFromDb(blobKey);
      throw errors.payloadTooLarge("上传文件总大小超出上限");
    }
  }

  const [firstRow] = await db
    .select({
      encoding: libraryBlobChunk.encoding,
      dataB64: libraryBlobChunk.dataB64,
    })
    .from(libraryBlobChunk)
    .where(and(eq(libraryBlobChunk.blobKey, blobKey), eq(libraryBlobChunk.chunkIndex, 0)))
    .limit(1);

  if (!firstRow) {
    throw errors.badRequest("读取首分片失败");
  }
  const firstChunk = decodeChunkPayload(firstRow.encoding, firstRow.dataB64);

  await db
    .update(libraryBlobChunk)
    .set({
      totalBytes: expectedOffset,
      committed: 1,
    })
    .where(eq(libraryBlobChunk.blobKey, blobKey));

  return {
    totalBytes: expectedOffset,
    chunkCount: metaRows.length,
    contentType: metaRows[0]!.contentType,
    firstChunk,
  };
}

/** Reassemble full Buffer from DB chunks (used for covers <= 5MB or TXT chapter counting fallback). */
export async function readFullBlobBuffer(
  blobKey: string,
  includeUncommitted = false,
): Promise<{ body: Buffer; contentType: string } | null> {
  await ensureLibraryBlobTable();
  const db = getDb();
  const rows = await db
    .select({
      chunkIndex: libraryBlobChunk.chunkIndex,
      encoding: libraryBlobChunk.encoding,
      dataB64: libraryBlobChunk.dataB64,
      contentType: libraryBlobChunk.contentType,
      committed: libraryBlobChunk.committed,
    })
    .from(libraryBlobChunk)
    .where(
      includeUncommitted
        ? eq(libraryBlobChunk.blobKey, blobKey)
        : and(eq(libraryBlobChunk.blobKey, blobKey), eq(libraryBlobChunk.committed, 1)),
    )
    .orderBy(asc(libraryBlobChunk.chunkIndex));

  if (rows.length === 0) return null;
  const parts = rows.map((r) => decodeChunkPayload(r.encoding, r.dataB64));
  return {
    body: Buffer.concat(parts),
    contentType: rows[0]!.contentType,
  };
}

export async function deleteBlobFromDb(blobKey: string): Promise<void> {
  try {
    await ensureLibraryBlobTable();
    await getDb().delete(libraryBlobChunk).where(eq(libraryBlobChunk.blobKey, blobKey));
  } catch {
    // Ignore when running in unit tests without migrated DB.
  }
}

function isServerlessOrRemoteDb(): boolean {
  return Boolean(process.env.VERCEL || isTursoConfigured());
}

export async function writeBookUpload(root: string, filename: string, bytes: Buffer) {
  const blobKey = `books/${filename}`;
  const contentType = bookContentType(filename);
  if (isServerlessOrRemoteDb()) {
    await storeBlobInDb(blobKey, bytes, contentType);
    return `/uploads/${blobKey}`;
  }
  try {
    return await writeLocalImage(root, blobKey, bytes);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
      await storeBlobInDb(blobKey, bytes, contentType);
      return `/uploads/${blobKey}`;
    }
    throw error;
  }
}

/**
 * Store a validated cover buffer:
 * 1) Configured external Imagebed / OSS if present (returns CDN URL directly),
 * 2) Chunked DB table on Vercel/Turso (returns `/uploads/covers/<filename>`),
 * 3) Local disk in dev/test with DB fallback on read-only filesystem.
 */
export async function storeCoverBuffer(
  root: string,
  filename: string,
  bytes: Buffer,
  mime: string,
): Promise<string> {
  const blobKey = `covers/${filename}`;

  const imagebed = await getImagebedRuntimeConfig().catch(() => null);
  if (imagebed) {
    try {
      const uploaded = await uploadToImagebed(imagebed, {
        key: blobKey,
        buffer: bytes,
        contentType: mime,
      });
      return uploaded.url;
    } catch (error) {
      console.warn("Imagebed cover upload failed, falling back to DB blob storage", error);
    }
  }

  const oss = getOssConfig();
  if (oss) {
    try {
      const objectKey = oss.prefix ? `${oss.prefix}/${blobKey}` : blobKey;
      await putOssObject(oss, objectKey, bytes, mime);
      return buildOssPublicUrl(oss, objectKey);
    } catch (error) {
      console.warn("OSS cover upload failed, falling back to DB blob storage", error);
    }
  }

  if (isServerlessOrRemoteDb()) {
    await storeBlobInDb(blobKey, bytes, mime);
    return `/uploads/${blobKey}`;
  }

  try {
    await writeLocalImage(root, blobKey, bytes);
    return `/uploads/${blobKey}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
      await storeBlobInDb(blobKey, bytes, mime);
      return `/uploads/${blobKey}`;
    }
    throw error;
  }
}

export async function writeCoverUpload(root: string, filename: string, bytes: Buffer) {
  const ext = path.extname(filename).toLowerCase();
  const mime = contentTypeForUpload(filename) ?? (ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg");
  return storeCoverBuffer(root, filename, bytes, mime);
}

export async function readBookUpload(root: string, segments: string[]) {
  if (!isBookUpload(segments)) throw errors.notFound("书籍文件不存在");
  const paths = [
    resolveUploadPath(root, segments),
    resolveUploadPath(path.join(process.cwd(), "public", "uploads"), segments),
  ];
  for (const file of paths) {
    try {
      return {
        body: await readFile(file),
        contentType: bookContentType(file),
      };
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }

  const fromDb = await readFullBlobBuffer(segments.join("/")).catch(() => null);
  if (fromDb) return fromDb;

  throw errors.notFound("书籍文件不存在");
}

function parseByteRange(
  rangeHeader: string | null | undefined,
  totalBytes: number,
): { start: number; end: number } | "unsatisfiable" | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalBytes) {
    return "unsatisfiable";
  }
  const requestedEnd = match[2] ? Number(match[2]) : start + MAX_RANGE_SLICE_BYTES - 1;
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return "unsatisfiable";
  }
  const end = Math.min(totalBytes - 1, requestedEnd, start + MAX_RANGE_SLICE_BYTES - 1);
  return { start, end };
}

/**
 * Build a streaming (200) or Range-sliced (206) Response for a book or cover stored
 * on local disk or in `library_blob_chunk`.
 */
export async function serveBookOrCoverResponse(
  root: string,
  segments: string[],
  rangeHeader: string | null,
): Promise<Response | null> {
  const book = isBookUpload(segments);
  const cover = !book && isCoverUpload(segments);
  if (!book && !cover) return null;

  const cacheControl = book ? "private, no-store" : "public, max-age=31536000, immutable";

  // 1) Try local disk first (preserves dev & unit-test behavior).
  const candidateFiles = [
    resolveUploadPath(root, segments),
    resolveUploadPath(path.join(process.cwd(), "public", "uploads"), segments),
  ];
  for (const file of candidateFiles) {
    try {
      const info = await stat(file);
      if (!info.isFile()) continue;
      const contentType = book
        ? bookContentType(file)
        : (contentTypeForUpload(file) ?? "image/jpeg");
      const fullBuf = await readFile(file);
      const range = parseByteRange(rangeHeader, fullBuf.byteLength);
      if (range === "unsatisfiable") {
        return new Response(null, {
          status: 416,
          headers: { "content-range": `bytes */${fullBuf.byteLength}` },
        });
      }
      if (range) {
        const slice = fullBuf.subarray(range.start, range.end + 1);
        return new Response(new Uint8Array(slice), {
          status: 206,
          headers: {
            "content-type": contentType,
            "content-length": String(slice.byteLength),
            "content-range": `bytes ${range.start}-${range.end}/${fullBuf.byteLength}`,
            "accept-ranges": "bytes",
            "x-content-type-options": "nosniff",
            "content-disposition": "inline",
            "cache-control": cacheControl,
          },
        });
      }
      return new Response(new Uint8Array(fullBuf), {
        status: 200,
        headers: {
          "content-type": contentType,
          "content-length": String(fullBuf.byteLength),
          "accept-ranges": "bytes",
          "x-content-type-options": "nosniff",
          "content-disposition": "inline",
          "cache-control": cacheControl,
        },
      });
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
        throw error;
      }
    }
  }

  // 2) Read from chunked DB table (`library_blob_chunk`).
  const blobKey = segments.join("/");
  let metaRows: Array<{
    chunkIndex: number;
    byteOffset: number;
    byteLength: number;
    contentType: string;
  }> = [];
  try {
    await ensureLibraryBlobTable();
    metaRows = await getDb()
      .select({
        chunkIndex: libraryBlobChunk.chunkIndex,
        byteOffset: libraryBlobChunk.byteOffset,
        byteLength: libraryBlobChunk.byteLength,
        contentType: libraryBlobChunk.contentType,
      })
      .from(libraryBlobChunk)
      .where(and(eq(libraryBlobChunk.blobKey, blobKey), eq(libraryBlobChunk.committed, 1)))
      .orderBy(asc(libraryBlobChunk.chunkIndex));
  } catch {
    metaRows = [];
  }

  if (metaRows.length === 0) return null;

  const totalBytes = metaRows.reduce((sum, r) => sum + r.byteLength, 0);
  const contentType = book
    ? bookContentType(segments[1]!)
    : (contentTypeForUpload(segments[1]!) ?? metaRows[0]!.contentType);

  const range = parseByteRange(rangeHeader, totalBytes);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${totalBytes}` },
    });
  }

  if (range) {
    const overlapping = metaRows.filter(
      (r) => r.byteOffset + r.byteLength > range.start && r.byteOffset <= range.end,
    );
    const firstIdx = overlapping[0]!.chunkIndex;
    const lastIdx = overlapping[overlapping.length - 1]!.chunkIndex;
    const dataRows = await getDb()
      .select({
        chunkIndex: libraryBlobChunk.chunkIndex,
        byteOffset: libraryBlobChunk.byteOffset,
        encoding: libraryBlobChunk.encoding,
        dataB64: libraryBlobChunk.dataB64,
      })
      .from(libraryBlobChunk)
      .where(
        and(
          eq(libraryBlobChunk.blobKey, blobKey),
          eq(libraryBlobChunk.committed, 1),
          gte(libraryBlobChunk.chunkIndex, firstIdx),
          lte(libraryBlobChunk.chunkIndex, lastIdx),
        ),
      )
      .orderBy(asc(libraryBlobChunk.chunkIndex));

    const combined = Buffer.concat(
      dataRows.map((r) => decodeChunkPayload(r.encoding, r.dataB64)),
    );
    const baseOffset = dataRows[0]!.byteOffset;
    const relStart = range.start - baseOffset;
    const relEnd = range.end - baseOffset + 1;
    const slice = combined.subarray(relStart, relEnd);

    return new Response(new Uint8Array(slice), {
      status: 206,
      headers: {
        "content-type": contentType,
        "content-length": String(slice.byteLength),
        "content-range": `bytes ${range.start}-${range.end}/${totalBytes}`,
        "accept-ranges": "bytes",
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
        "cache-control": cacheControl,
      },
    });
  }

  // Full GET: stream one 1 MB chunk at a time so peak memory stays tiny.
  let nextArrayIdx = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (nextArrayIdx >= metaRows.length) {
        controller.close();
        return;
      }
      const targetChunkIndex = metaRows[nextArrayIdx]!.chunkIndex;
      nextArrayIdx += 1;
      const [row] = await getDb()
        .select({
          encoding: libraryBlobChunk.encoding,
          dataB64: libraryBlobChunk.dataB64,
        })
        .from(libraryBlobChunk)
        .where(
          and(
            eq(libraryBlobChunk.blobKey, blobKey),
            eq(libraryBlobChunk.committed, 1),
            eq(libraryBlobChunk.chunkIndex, targetChunkIndex),
          ),
        )
        .limit(1);
      if (!row) {
        controller.error(new Error("Missing committed blob chunk"));
        return;
      }
      const decoded = decodeChunkPayload(row.encoding, row.dataB64);
      controller.enqueue(new Uint8Array(decoded));
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": contentType,
      "content-length": String(totalBytes),
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
      "cache-control": cacheControl,
    },
  });
}

export async function removeBookUpload(root: string, fileUrl: string) {
  if (!fileUrl.startsWith("/uploads/")) return;
  const segments = fileUrl.slice("/uploads/".length).split("/");
  if (!isBookUpload(segments)) return;
  await Promise.all([
    removeUploadSegments(root, segments),
    deleteBlobFromDb(segments.join("/")),
  ]);
}

export async function removeCoverUpload(root: string, url: string) {
  if (!url.startsWith("/uploads/")) return;
  const segments = url.slice("/uploads/".length).split("/");
  if (!isCoverUpload(segments)) return;
  await Promise.all([
    removeUploadSegments(root, segments),
    deleteBlobFromDb(segments.join("/")),
  ]);
}

async function removeUploadSegments(root: string, segments: string[]) {
  const roots = new Set([root, path.join(process.cwd(), "public", "uploads")]);
  for (const directory of roots) {
    try {
      await unlink(resolveUploadPath(directory, segments));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!["ENOENT", "ENOTDIR", "EROFS", "EACCES"].includes(code)) throw error;
    }
  }
}
