import { randomUUID } from "node:crypto";
import path from "node:path";
import { requireAdmin } from "@/server/auth/guard";
import { errors } from "@/server/http/errors";
import { handle } from "@/server/http/handler";
import { assertSameOrigin } from "@/server/http/origin";
import { assertWritable } from "@/server/http/write-guard";
import { bookStatus, getLibraryService, isSafeCoverUrl } from "@/server/modules/library";
import { getUploadRoot } from "@/server/storage";
import {
  BOOK_CHUNK_BYTES,
  BOOK_FILENAME,
  bookContentType,
  deleteBlobFromDb,
  finalizeBlobUpload,
  inspectCover,
  MAX_BOOK_BYTES,
  MAX_COVER_BYTES,
  putBlobChunk,
  readFullBlobBuffer,
  removeBookUpload,
  removeCoverUpload,
  writeBookUpload,
  writeCoverUpload,
} from "@/server/storage/books";
import { splitChapters } from "@/lib/library-chapters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const FORMATS: Record<string, "epub" | "txt"> = {
  ".epub": "epub",
  ".txt": "txt",
};

function assertValidUploadKey(raw: unknown): { uploadKey: string; format: "epub" | "txt" } {
  const uploadKey = typeof raw === "string" ? raw.trim() : "";
  if (!BOOK_FILENAME.test(uploadKey)) {
    throw errors.badRequest("无效的分片上传标识");
  }
  const ext = path.extname(uploadKey).toLowerCase();
  const format = FORMATS[ext];
  if (!format) throw errors.badRequest("只支持 EPUB 与 TXT");
  return { uploadKey, format };
}

export async function POST(request: Request) {
  return handle(
    async () => {
      assertWritable();
      assertSameOrigin(request);
      await requireAdmin();

      const declared = Number(request.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_BOOK_BYTES + MAX_COVER_BYTES + 256 * 1024) {
        throw errors.payloadTooLarge("书籍文件不能超过 50MB，封面不能超过 5MB");
      }

      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        throw errors.badRequest("无效的上传请求");
      }

      const phaseRaw = form.get("phase");
      const phase = typeof phaseRaw === "string" ? phaseRaw.trim() : "";

      /* ------------------------------------------------------------ */
      /* Chunked upload protocol (init -> chunk* -> complete / abort) */
      /* ------------------------------------------------------------ */
      if (phase === "init") {
        const ext = String(form.get("ext") ?? "").trim().toLowerCase();
        if (!FORMATS[ext]) {
          throw errors.badRequest("只支持 EPUB 与 TXT");
        }
        const totalBytes = Number(form.get("totalBytes"));
        if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
          throw errors.badRequest("书籍文件为空");
        }
        if (totalBytes > MAX_BOOK_BYTES) {
          throw errors.payloadTooLarge("书籍文件不能超过 50MB");
        }
        const uploadKey = `${randomUUID()}${ext}`;
        return { uploadKey, chunkBytes: BOOK_CHUNK_BYTES };
      }

      if (phase === "chunk") {
        const { uploadKey } = assertValidUploadKey(form.get("uploadKey"));
        const chunkIndex = Number(form.get("chunkIndex"));
        const byteOffset = Number(form.get("byteOffset"));
        const totalBytes = Number(form.get("totalBytes"));
        if (
          !Number.isSafeInteger(chunkIndex) ||
          chunkIndex < 0 ||
          chunkIndex > 200 ||
          !Number.isSafeInteger(byteOffset) ||
          byteOffset < 0 ||
          !Number.isSafeInteger(totalBytes) ||
          totalBytes <= 0 ||
          totalBytes > MAX_BOOK_BYTES
        ) {
          throw errors.badRequest("分片参数无效");
        }
        const chunk = form.get("chunk");
        if (!(chunk instanceof Blob) || chunk.size <= 0) {
          throw errors.badRequest("上传分片为空");
        }
        if (chunk.size > BOOK_CHUNK_BYTES + 128 * 1024) {
          throw errors.payloadTooLarge("单个分片不能超过 1MB");
        }
        const rawChunk = Buffer.from(await chunk.arrayBuffer());
        await putBlobChunk({
          blobKey: `books/${uploadKey}`,
          chunkIndex,
          byteOffset,
          totalBytes,
          contentType: bookContentType(uploadKey),
          rawChunk,
          committed: false,
        });
        return { ok: true, chunkIndex, receivedBytes: rawChunk.length };
      }

      if (phase === "abort") {
        const { uploadKey } = assertValidUploadKey(form.get("uploadKey"));
        await deleteBlobFromDb(`books/${uploadKey}`);
        return { ok: true };
      }

      if (phase === "complete") {
        const { uploadKey, format } = assertValidUploadKey(form.get("uploadKey"));
        const blobKey = `books/${uploadKey}`;
        const finalized = await finalizeBlobUpload(blobKey, MAX_BOOK_BYTES);

        let totalUnits = Number(form.get("totalUnits") ?? 0);
        if (format === "epub") {
          if (
            finalized.firstChunk.length < 4 ||
            finalized.firstChunk.readUInt32LE(0) !== 0x04034b50
          ) {
            await deleteBlobFromDb(blobKey);
            throw errors.badRequest("无法识别 EPUB 文件");
          }
          if (!Number.isSafeInteger(totalUnits) || totalUnits < 0) totalUnits = 0;
        } else {
          if (!Number.isSafeInteger(totalUnits) || totalUnits <= 0) {
            const full = await readFullBlobBuffer(blobKey, true);
            const text = full ? new TextDecoder("utf-8").decode(full.body) : "";
            totalUnits = splitChapters(text).length;
          }
          if (totalUnits <= 0) {
            await deleteBlobFromDb(blobKey);
            throw errors.badRequest("TXT 没有可阅读的内容");
          }
        }

        let cover = "";
        const coverInput = form.get("cover");
        if (typeof coverInput === "string" && coverInput.trim()) {
          cover = coverInput.trim();
          if (cover.length > 1000 || !isSafeCoverUrl(cover)) {
            await deleteBlobFromDb(blobKey);
            throw errors.badRequest("封面地址无效");
          }
        }

        const originalName =
          typeof form.get("originalName") === "string" ? String(form.get("originalName")) : "";
        const titleFromName = originalName.replace(/\.[^.]+$/, "").trim() || "未命名";
        const titleInput = form.get("title");
        const title =
          typeof titleInput === "string" && titleInput.trim()
            ? titleInput.trim().slice(0, 200)
            : titleFromName.slice(0, 200);
        const authorInput = form.get("author");
        const author = typeof authorInput === "string" ? authorInput.trim().slice(0, 100) : "";
        const categoryInput = form.get("category");
        const category = typeof categoryInput === "string" ? categoryInput.trim().slice(0, 40) : "";
        const statusInput = form.get("status");
        const parsedStatus = bookStatus.safeParse(
          typeof statusInput === "string" ? statusInput : undefined,
        );
        const status = parsedStatus.success ? parsedStatus.data : "reading";
        const noteInput = form.get("note");
        const note = typeof noteInput === "string" ? noteInput.trim().slice(0, 2000) : "";

        const fileUrl = `/uploads/books/${uploadKey}`;
        try {
          const created = await getLibraryService().create({
            title,
            author,
            category,
            format,
            fileUrl,
            bytes: finalized.totalBytes,
            totalUnits,
            cover,
            status,
            note,
          });
          return { ...created, format, bytes: finalized.totalBytes, totalUnits };
        } catch (error) {
          await deleteBlobFromDb(blobKey);
          throw error;
        }
      }

      /* ------------------------------------------------------------ */
      /* Legacy single-shot FormData upload (for small files & tests) */
      /* ------------------------------------------------------------ */
      const file = form.get("file");
      if (!(file instanceof File)) throw errors.badRequest("请选择要上传的书籍文件");

      const ext = path.extname(file.name).toLowerCase();
      const format = FORMATS[ext];
      if (!format) throw errors.badRequest("只支持 EPUB 与 TXT");
      if (file.size > MAX_BOOK_BYTES) throw errors.payloadTooLarge("书籍文件不能超过 50MB");
      if (!file.size) throw errors.badRequest("书籍文件为空");

      let buffer = Buffer.from(await file.arrayBuffer());
      let totalUnits = 0;
      if (format === "txt") {
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
        } catch {
          try {
            text = new TextDecoder("gb18030", { fatal: true }).decode(buffer);
          } catch {
            throw errors.badRequest("TXT 必须使用 UTF-8 或 GB18030 编码");
          }
        }
        totalUnits = splitChapters(text).length;
        if (!totalUnits) throw errors.badRequest("TXT 没有可阅读的内容");
        buffer = Buffer.from(text, "utf8");
        if (buffer.length > MAX_BOOK_BYTES) throw errors.payloadTooLarge("转码后的 TXT 不能超过 50MB");
      } else if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) {
        throw errors.badRequest("无法识别 EPUB 文件");
      }
      const root = getUploadRoot();

      let cover = "";
      let coverWritten = false;
      const coverInput = form.get("cover");
      if (coverInput instanceof File && coverInput.size > 0) {
        if (coverInput.size > MAX_COVER_BYTES) {
          throw errors.payloadTooLarge("封面图片不能超过 5MB");
        }
        const coverBuffer = Buffer.from(await coverInput.arrayBuffer());
        const image = inspectCover(coverBuffer, coverInput.type);
        const coverFilename = `${randomUUID()}.${image.ext}`;
        cover = await writeCoverUpload(root, coverFilename, coverBuffer);
        coverWritten = true;
      } else if (typeof coverInput === "string" && coverInput.trim()) {
        cover = coverInput.trim();
        if (cover.length > 1000 || !isSafeCoverUrl(cover)) {
          throw errors.badRequest("封面地址无效");
        }
      }

      const filename = `${randomUUID()}${ext}`;
      const fileUrl = `/uploads/books/${filename}`;

      const titleFromName = file.name.replace(/\.[^.]+$/, "").trim() || "未命名";
      const titleInput = form.get("title");
      const title =
        typeof titleInput === "string" && titleInput.trim()
          ? titleInput.trim().slice(0, 200)
          : titleFromName.slice(0, 200);
      const authorInput = form.get("author");
      const author = typeof authorInput === "string" ? authorInput.trim().slice(0, 100) : "";
      const categoryInput = form.get("category");
      const category = typeof categoryInput === "string" ? categoryInput.trim().slice(0, 40) : "";
      const statusInput = form.get("status");
      const parsedStatus = bookStatus.safeParse(typeof statusInput === "string" ? statusInput : undefined);
      const status = parsedStatus.success ? parsedStatus.data : "reading";
      const noteInput = form.get("note");
      const note = typeof noteInput === "string" ? noteInput.trim().slice(0, 2000) : "";

      try {
        await writeBookUpload(root, filename, buffer);
        const created = await getLibraryService().create({
          title,
          author,
          category,
          format,
          fileUrl,
          bytes: buffer.length,
          totalUnits,
          cover,
          status,
          note,
        });
        return { ...created, format, bytes: buffer.length, totalUnits };
      } catch (error) {
        await removeBookUpload(root, fileUrl).catch((reason) =>
          console.error("Failed to clean up book upload", reason),
        );
        if (coverWritten) {
          await removeCoverUpload(root, cover).catch((reason) =>
            console.error("Failed to clean up cover upload", reason),
          );
        }
        throw error;
      }
    },
    { request },
  );
}
