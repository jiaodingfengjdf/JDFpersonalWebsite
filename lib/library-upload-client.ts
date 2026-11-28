"use client";

import { splitChapters } from "@/lib/library-chapters";
import { siteAdminRequest } from "@/lib/site-admin-request";
import type { BookStatus } from "@/server/modules/library/contracts";

/** 1 MB per HTTP upload slice — safely under Vercel's 4.5 MB request payload ceiling. */
const UPLOAD_CHUNK_BYTES = 1024 * 1024;
/** 2 MB per HTTP Range download slice when reading large books. */
const DOWNLOAD_SLICE_BYTES = 2 * 1024 * 1024;
const MAX_BOOK_BYTES = 50 * 1024 * 1024;
const MAX_COVER_BYTES = 5 * 1024 * 1024;
const UPLOAD_CONCURRENCY = 3;

export interface UploadBookClientInput {
  file: File;
  title?: string;
  author?: string;
  category?: string;
  status?: BookStatus;
  note?: string;
  coverFile?: File | null;
  coverUrl?: string;
  onProgress?: (percent: number, stageText: string) => void;
}

export interface UploadBookClientResult {
  id: number;
  format: "epub" | "txt";
  bytes: number;
  totalUnits: number;
}

function decodeTxtBytes(raw: ArrayBuffer): { utf8Bytes: Uint8Array; totalUnits: number } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    try {
      text = new TextDecoder("gb18030", { fatal: true }).decode(raw);
    } catch {
      throw new Error("TXT 必须使用 UTF-8 或 GB18030 编码");
    }
  }
  const chapters = splitChapters(text);
  if (!chapters.length) {
    throw new Error("TXT 没有可阅读的内容");
  }
  const utf8Bytes = new TextEncoder().encode(text);
  if (utf8Bytes.byteLength > MAX_BOOK_BYTES) {
    throw new Error("转码后的 TXT 不能超过 50MB");
  }
  return { utf8Bytes, totalUnits: chapters.length };
}

function verifyEpubMagic(raw: ArrayBuffer): Uint8Array {
  const bytes = new Uint8Array(raw);
  if (
    bytes.byteLength < 4 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    throw new Error("无法识别 EPUB 文件（非标准 EPUB/ZIP 格式）");
  }
  return bytes;
}

/**
 * Upload a cover image (`<= 5MB`). Uses single-shot POST when `<= 2MB`, or 1 MB
 * chunked upload when `2MB < size <= 5MB` so 4.5MB+ covers never trigger HTTP 413.
 */
export async function uploadCoverClient(input: {
  file: File;
  bookId?: number;
  onProgress?: (percent: number) => void;
}): Promise<{ url: string }> {
  const { file, bookId, onProgress } = input;
  if (!file.size) throw new Error("封面图片为空");
  if (file.size > MAX_COVER_BYTES) throw new Error("封面图片不能超过 5MB");

  if (file.size <= 2 * UPLOAD_CHUNK_BYTES) {
    const form = new FormData();
    form.append("file", file);
    if (bookId !== undefined) form.append("bookId", String(bookId));
    const res = await siteAdminRequest<{ url: string }>("/api/admin/library/cover", {
      method: "POST",
      body: form,
    });
    onProgress?.(100);
    return res;
  }

  const raw = new Uint8Array(await file.arrayBuffer());
  const totalBytes = raw.byteLength;
  const totalChunks = Math.ceil(totalBytes / UPLOAD_CHUNK_BYTES);

  const initForm = new FormData();
  initForm.append("phase", "init");
  initForm.append("mime", file.type || "image/jpeg");
  initForm.append("totalBytes", String(totalBytes));
  const { uploadKey } = await siteAdminRequest<{ uploadKey: string }>(
    "/api/admin/library/cover",
    { method: "POST", body: initForm },
  );

  try {
    for (let i = 0; i < totalChunks; i += 1) {
      const start = i * UPLOAD_CHUNK_BYTES;
      const end = Math.min(totalBytes, start + UPLOAD_CHUNK_BYTES);
      const chunkForm = new FormData();
      chunkForm.append("phase", "chunk");
      chunkForm.append("uploadKey", uploadKey);
      chunkForm.append("chunkIndex", String(i));
      chunkForm.append("byteOffset", String(start));
      chunkForm.append("totalBytes", String(totalBytes));
      chunkForm.append("chunk", new Blob([raw.slice(start, end)], { type: "application/octet-stream" }), `part-${i}`);
      await siteAdminRequest("/api/admin/library/cover", {
        method: "POST",
        body: chunkForm,
      });
      onProgress?.(Math.round(((i + 1) / totalChunks) * 90));
    }

    const doneForm = new FormData();
    doneForm.append("phase", "complete");
    doneForm.append("uploadKey", uploadKey);
    doneForm.append("mime", file.type || "image/jpeg");
    if (bookId !== undefined) doneForm.append("bookId", String(bookId));
    const result = await siteAdminRequest<{ url: string }>("/api/admin/library/cover", {
      method: "POST",
      body: doneForm,
    });
    onProgress?.(100);
    return result;
  } catch (error) {
    const abortForm = new FormData();
    abortForm.append("phase", "abort");
    abortForm.append("uploadKey", uploadKey);
    void siteAdminRequest("/api/admin/library/cover", {
      method: "POST",
      body: abortForm,
    }).catch(() => {});
    throw error;
  }
}

/**
 * Chunked book upload (`<= 50MB` EPUB/TXT) that keeps every HTTP request `<= 1MB`,
 * completely eliminating HTTP 413 Payload Too Large on Vercel & Cloudflare.
 */
export async function uploadBookClient(
  input: UploadBookClientInput,
): Promise<UploadBookClientResult> {
  const { file, onProgress } = input;
  const lower = file.name.toLowerCase();
  const ext = lower.endsWith(".epub") ? ".epub" : lower.endsWith(".txt") ? ".txt" : "";
  if (!ext) throw new Error("只支持 EPUB 与 TXT 格式");
  if (!file.size) throw new Error("书籍文件为空");
  if (file.size > MAX_BOOK_BYTES) throw new Error("书籍文件不能超过 50MB");

  onProgress?.(2, "正在校验与预处理文件…");
  const arrayBuf = await file.arrayBuffer();
  let payloadBytes: Uint8Array;
  let precomputedUnits = 0;

  if (ext === ".txt") {
    const decoded = decodeTxtBytes(arrayBuf);
    payloadBytes = decoded.utf8Bytes;
    precomputedUnits = decoded.totalUnits;
  } else {
    payloadBytes = verifyEpubMagic(arrayBuf);
  }

  let resolvedCoverUrl = input.coverUrl?.trim() ?? "";
  if (input.coverFile && input.coverFile.size > 0) {
    onProgress?.(5, "正在上传封面图片…");
    const uploadedCover = await uploadCoverClient({ file: input.coverFile });
    resolvedCoverUrl = uploadedCover.url;
  }

  const totalBytes = payloadBytes.byteLength;
  const totalChunks = Math.ceil(totalBytes / UPLOAD_CHUNK_BYTES);

  onProgress?.(8, "正在初始化分片上传…");
  const initForm = new FormData();
  initForm.append("phase", "init");
  initForm.append("ext", ext);
  initForm.append("totalBytes", String(totalBytes));
  const { uploadKey } = await siteAdminRequest<{ uploadKey: string }>(
    "/api/admin/library/upload",
    { method: "POST", body: initForm },
  );

  try {
    let completedChunks = 0;
    let nextIndex = 0;

    async function worker(): Promise<void> {
      while (nextIndex < totalChunks) {
        const current = nextIndex;
        nextIndex += 1;
        const start = current * UPLOAD_CHUNK_BYTES;
        const end = Math.min(totalBytes, start + UPLOAD_CHUNK_BYTES);
        const slice = payloadBytes.slice(start, end);

        const chunkForm = new FormData();
        chunkForm.append("phase", "chunk");
        chunkForm.append("uploadKey", uploadKey);
        chunkForm.append("chunkIndex", String(current));
        chunkForm.append("byteOffset", String(start));
        chunkForm.append("totalBytes", String(totalBytes));
        chunkForm.append(
          "chunk",
          new Blob([slice], { type: "application/octet-stream" }),
          `chunk-${current}`,
        );

        await siteAdminRequest("/api/admin/library/upload", {
          method: "POST",
          body: chunkForm,
        });

        completedChunks += 1;
        const pct = Math.min(94, 10 + Math.round((completedChunks / totalChunks) * 84));
        onProgress?.(pct, `上传分片 ${completedChunks} / ${totalChunks}（${pct}%）…`);
      }
    }

    const workers = Array.from(
      { length: Math.min(UPLOAD_CONCURRENCY, totalChunks) },
      () => worker(),
    );
    await Promise.all(workers);

    onProgress?.(96, "正在合并校验并写入书架…");
    const completeForm = new FormData();
    completeForm.append("phase", "complete");
    completeForm.append("uploadKey", uploadKey);
    completeForm.append("originalName", file.name);
    if (input.title?.trim()) completeForm.append("title", input.title.trim());
    if (input.author?.trim()) completeForm.append("author", input.author.trim());
    if (input.category?.trim()) completeForm.append("category", input.category.trim());
    if (input.status) completeForm.append("status", input.status);
    if (input.note?.trim()) completeForm.append("note", input.note.trim());
    if (resolvedCoverUrl) completeForm.append("cover", resolvedCoverUrl);
    if (precomputedUnits > 0) completeForm.append("totalUnits", String(precomputedUnits));

    const created = await siteAdminRequest<UploadBookClientResult>(
      "/api/admin/library/upload",
      { method: "POST", body: completeForm },
    );
    onProgress?.(100, "上传完成");
    return created;
  } catch (error) {
    const abortForm = new FormData();
    abortForm.append("phase", "abort");
    abortForm.append("uploadKey", uploadKey);
    void siteAdminRequest("/api/admin/library/upload", {
      method: "POST",
      body: abortForm,
    }).catch(() => {});
    throw error;
  }
}

/**
 * Fetch a book binary (`ArrayBuffer`) for the online reader.
 * Automatically uses 2 MB HTTP Range requests (`bytes=start-end`) for `/uploads/books/*`
 * files larger than 2.5 MB so even a 50 MB EPUB/TXT loads reliably across serverless edges.
 */
export async function fetchBookBytesClient(
  fileUrl: string,
  expectedBytes: number,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  if (!fileUrl.startsWith("/uploads/books/") || expectedBytes <= 2.5 * 1024 * 1024) {
    const response = await fetch(fileUrl, { signal });
    if (!response.ok) throw new Error("书籍文件无法读取，请重试或重新上传。");
    return response.arrayBuffer();
  }

  // Probe first slice via Range; if server responds 200 (unranged full body), return immediately.
  const firstEnd = Math.min(expectedBytes - 1, DOWNLOAD_SLICE_BYTES - 1);
  const firstRes = await fetch(fileUrl, {
    signal,
    headers: { Range: `bytes=0-${firstEnd}` },
  });
  if (!firstRes.ok) {
    throw new Error("书籍文件无法读取，请重试或重新上传。");
  }
  if (firstRes.status === 200) {
    return firstRes.arrayBuffer();
  }

  // Parse actual total bytes from `Content-Range: bytes 0-X/TOTAL`.
  const contentRange = firstRes.headers.get("content-range") ?? "";
  const totalMatch = /\/(\d+)$/.exec(contentRange);
  const totalBytes = totalMatch ? Number(totalMatch[1]) : expectedBytes;
  const firstChunk = new Uint8Array(await firstRes.arrayBuffer());

  if (firstChunk.byteLength >= totalBytes) {
    return firstChunk.buffer.slice(
      firstChunk.byteOffset,
      firstChunk.byteOffset + firstChunk.byteLength,
    );
  }

  const output = new Uint8Array(totalBytes);
  output.set(firstChunk, 0);

  let nextOffset = firstChunk.byteLength;
  while (nextOffset < totalBytes) {
    const end = Math.min(totalBytes - 1, nextOffset + DOWNLOAD_SLICE_BYTES - 1);
    const res = await fetch(fileUrl, {
      signal,
      headers: { Range: `bytes=${nextOffset}-${end}` },
    });
    if (!res.ok) {
      throw new Error("书籍分片读取中断，请刷新重试。");
    }
    const part = new Uint8Array(await res.arrayBuffer());
    if (!part.byteLength) {
      throw new Error("书籍文件读取不完整，请重新上传。");
    }
    output.set(part, nextOffset);
    nextOffset += part.byteLength;
  }

  return output.buffer;
}
