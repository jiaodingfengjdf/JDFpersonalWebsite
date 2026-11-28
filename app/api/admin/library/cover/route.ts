import { randomUUID } from "node:crypto";
import { requireAdmin } from "@/server/auth/guard";
import { errors } from "@/server/http/errors";
import { handle } from "@/server/http/handler";
import { assertSameOrigin } from "@/server/http/origin";
import { enforceRateLimit } from "@/server/http/rate-limit";
import { assertWritable } from "@/server/http/write-guard";
import { getLibraryService } from "@/server/modules/library";
import { getUploadRoot } from "@/server/storage";
import {
  BOOK_CHUNK_BYTES,
  COVER_FILENAME,
  deleteBlobFromDb,
  finalizeBlobUpload,
  inspectCover,
  MAX_COVER_BYTES,
  putBlobChunk,
  readFullBlobBuffer,
  removeCoverUpload,
  storeCoverBuffer,
} from "@/server/storage/books";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const EXT_BY_MIME: Record<string, "jpg" | "png" | "webp"> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function assertValidCoverKey(raw: unknown): string {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!COVER_FILENAME.test(key)) {
    throw errors.badRequest("无效的封面上传标识");
  }
  return key;
}

async function applyCoverToBookIfRequested(
  root: string,
  bookIdInput: FormDataEntryValue | null,
  url: string,
): Promise<void> {
  if (bookIdInput === null || bookIdInput === "") return;
  const bookId = Number(bookIdInput);
  if (!Number.isSafeInteger(bookId) || bookId <= 0) {
    throw errors.badRequest("书籍 ID 无效");
  }
  const service = getLibraryService();
  const previous = await service.get(bookId);
  await service.setCover(bookId, url);
  if (previous.cover && previous.cover !== url) {
    await removeCoverUpload(root, previous.cover).catch((reason) =>
      console.error("Failed to clean up previous book cover", reason),
    );
  }
}

/**
 * Upload a book cover (JPG/PNG/WebP, <=5MB). Supports both single-shot FormData
 * and 1 MB chunked upload (`phase = init | chunk | complete | abort`) so 4.5MB+
 * covers never hit Vercel's request size ceiling.
 */
export async function POST(request: Request) {
  return handle(
    async () => {
      assertWritable();
      assertSameOrigin(request);
      const admin = await requireAdmin();

      const declared = Number(request.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_COVER_BYTES + 128 * 1024) {
        throw errors.payloadTooLarge("封面图片不能超过 5MB");
      }

      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        throw errors.badRequest("无效的上传请求");
      }

      const phaseRaw = form.get("phase");
      const phase = typeof phaseRaw === "string" ? phaseRaw.trim() : "";
      const root = getUploadRoot();

      if (phase === "init") {
        enforceRateLimit(`upload:cover:${admin.id}`, 40, 60 * 60 * 1000);
        const mime = String(form.get("mime") ?? "image/jpeg").trim().toLowerCase();
        const ext = EXT_BY_MIME[mime] ?? "jpg";
        const totalBytes = Number(form.get("totalBytes"));
        if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
          throw errors.badRequest("封面图片为空");
        }
        if (totalBytes > MAX_COVER_BYTES) {
          throw errors.payloadTooLarge("封面图片不能超过 5MB");
        }
        return { uploadKey: `${randomUUID()}.${ext}` };
      }

      if (phase === "chunk") {
        const uploadKey = assertValidCoverKey(form.get("uploadKey"));
        const chunkIndex = Number(form.get("chunkIndex"));
        const byteOffset = Number(form.get("byteOffset"));
        const totalBytes = Number(form.get("totalBytes"));
        if (
          !Number.isSafeInteger(chunkIndex) ||
          chunkIndex < 0 ||
          chunkIndex > 20 ||
          !Number.isSafeInteger(byteOffset) ||
          byteOffset < 0 ||
          !Number.isSafeInteger(totalBytes) ||
          totalBytes <= 0 ||
          totalBytes > MAX_COVER_BYTES
        ) {
          throw errors.badRequest("封面分片参数无效");
        }
        const chunk = form.get("chunk");
        if (!(chunk instanceof Blob) || chunk.size <= 0) {
          throw errors.badRequest("封面分片为空");
        }
        if (chunk.size > BOOK_CHUNK_BYTES + 128 * 1024) {
          throw errors.payloadTooLarge("单个封面分片不能超过 1MB");
        }
        await putBlobChunk({
          blobKey: `covers-staging/${uploadKey}`,
          chunkIndex,
          byteOffset,
          totalBytes,
          contentType: "application/octet-stream",
          rawChunk: Buffer.from(await chunk.arrayBuffer()),
          committed: false,
        });
        return { ok: true, chunkIndex };
      }

      if (phase === "abort") {
        const uploadKey = assertValidCoverKey(form.get("uploadKey"));
        await deleteBlobFromDb(`covers-staging/${uploadKey}`);
        return { ok: true };
      }

      if (phase === "complete") {
        const uploadKey = assertValidCoverKey(form.get("uploadKey"));
        const stagingKey = `covers-staging/${uploadKey}`;
        try {
          await finalizeBlobUpload(stagingKey, MAX_COVER_BYTES);
          const assembled = await readFullBlobBuffer(stagingKey, true);
          if (!assembled) throw errors.badRequest("封面分片读取失败");
          const declaredMime = String(form.get("mime") ?? "").trim() || undefined;
          const image = inspectCover(assembled.body, declaredMime);
          const finalFilename = `${randomUUID()}.${image.ext}`;
          const url = await storeCoverBuffer(root, finalFilename, assembled.body, image.mime);
          try {
            await applyCoverToBookIfRequested(root, form.get("bookId"), url);
          } catch (err) {
            await removeCoverUpload(root, url).catch(() => {});
            throw err;
          }
          return { url };
        } finally {
          await deleteBlobFromDb(stagingKey);
        }
      }

      enforceRateLimit(`upload:cover:${admin.id}`, 40, 60 * 60 * 1000);

      const file = form.get("file");
      if (!(file instanceof File)) throw errors.badRequest("请选择封面图片");
      if (!file.size) throw errors.badRequest("封面图片为空");
      if (file.size > MAX_COVER_BYTES) throw errors.payloadTooLarge("封面图片不能超过 5MB");

      const buffer = Buffer.from(await file.arrayBuffer());
      const image = inspectCover(buffer, file.type);
      const filename = `${randomUUID()}.${image.ext}`;
      const url = await storeCoverBuffer(root, filename, buffer, image.mime);

      try {
        await applyCoverToBookIfRequested(root, form.get("bookId"), url);
      } catch (error) {
        await removeCoverUpload(root, url).catch((reason) =>
          console.error("Failed to clean up cover upload", reason),
        );
        throw error;
      }

      return { url };
    },
    { request },
  );
}
