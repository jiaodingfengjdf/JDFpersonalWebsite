import { handle } from "@/server/http/handler";
import { getUploadRoot } from "@/server/storage";
import { readLocalImage } from "@/server/storage/local";
import { serveBookOrCoverResponse } from "@/server/storage/books";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serve files written by local storage or chunked DB book/cover storage.
 *
 * Supports HTTP Range (`bytes=start-end` -> 206 Partial Content) and chunked
 * ReadableStream responses for UUID book & cover paths so large EPUB/TXT files
 * stream reliably on serverless runtimes without exceeding payload caps.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  return handle(
    async () => {
      const { path: segments } = await params;
      const root = getUploadRoot();

      const bookOrCover = await serveBookOrCoverResponse(
        root,
        segments,
        request.headers.get("range"),
      );
      if (bookOrCover) return bookOrCover;

      const { body, contentType } = await readLocalImage(root, segments);
      return new Response(new Uint8Array(body), {
        headers: {
          "content-type": contentType,
          "content-length": String(body.byteLength),
          "x-content-type-options": "nosniff",
          "content-disposition": "inline",
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    },
    { request },
  );
}
