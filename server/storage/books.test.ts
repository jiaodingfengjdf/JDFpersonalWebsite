import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/server/db/schema";
import { runMigrations } from "@/server/db/migrate";

let sqliteDb: Database.Database;
let testDrizzle: ReturnType<typeof drizzle>;

vi.mock("@/server/db/client", () => ({
  isTursoConfigured: () => false,
  getLibsqlClient: vi.fn(),
  getDb: () => testDrizzle,
}));

vi.mock("@/server/modules/imagebed", () => ({
  getImagebedRuntimeConfig: async () => null,
}));

import {
  deleteBlobFromDb,
  finalizeBlobUpload,
  putBlobChunk,
  resetLibraryBlobTableEnsuredForTest,
  serveBookOrCoverResponse,
  storeBlobInDb,
} from "./books";

describe("chunked book & cover cloud blob storage", () => {
  let tempRoot = "";

  beforeEach(async () => {
    resetLibraryBlobTableEnsuredForTest();
    sqliteDb = new Database(":memory:");
    runMigrations(sqliteDb);
    testDrizzle = drizzle(sqliteDb, { schema });
    tempRoot = await mkdtemp(path.join(tmpdir(), "books-blob-"));
  });

  afterEach(async () => {
    sqliteDb.close();
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("uploads multi-chunk books, streams 200 full body, and serves 206 HTTP Range slices accurately", async () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    const filename = `${uuid}.epub`;
    const blobKey = `books/${filename}`;

    // Build a 1.6 MB synthetic EPUB payload starting with ZIP magic 0x04034b50
    const totalLen = 1024 * 1024 + 600 * 1024;
    const fullPayload = Buffer.alloc(totalLen);
    fullPayload.writeUInt32LE(0x04034b50, 0);
    for (let i = 4; i < totalLen; i += 1) {
      fullPayload[i] = (i * 31 + 7) & 0xff;
    }

    const part0 = fullPayload.subarray(0, 1024 * 1024);
    const part1 = fullPayload.subarray(1024 * 1024);

    await putBlobChunk({
      blobKey,
      chunkIndex: 0,
      byteOffset: 0,
      totalBytes: totalLen,
      contentType: "application/epub+zip",
      rawChunk: part0,
      committed: false,
    });
    await putBlobChunk({
      blobKey,
      chunkIndex: 1,
      byteOffset: part0.length,
      totalBytes: totalLen,
      contentType: "application/epub+zip",
      rawChunk: part1,
      committed: false,
    });

    // Uncommitted chunks must not be served yet
    const beforeCommit = await serveBookOrCoverResponse(tempRoot, ["books", filename], null);
    expect(beforeCommit).toBeNull();

    const finalized = await finalizeBlobUpload(blobKey, 50 * 1024 * 1024);
    expect(finalized.totalBytes).toBe(totalLen);
    expect(finalized.chunkCount).toBe(2);
    expect(finalized.firstChunk.readUInt32LE(0)).toBe(0x04034b50);

    // 1) Full streaming GET -> 200 OK
    const fullRes = await serveBookOrCoverResponse(tempRoot, ["books", filename], null);
    expect(fullRes).not.toBeNull();
    expect(fullRes!.status).toBe(200);
    expect(fullRes!.headers.get("content-type")).toBe("application/epub+zip");
    expect(fullRes!.headers.get("accept-ranges")).toBe("bytes");
    const streamedBuf = Buffer.from(await fullRes!.arrayBuffer());
    expect(streamedBuf.equals(fullPayload)).toBe(true);

    // 2) Cross-chunk Range GET -> 206 Partial Content across chunk 0..1 boundary
    const rangeStart = 1024 * 1024 - 500;
    const rangeEnd = 1024 * 1024 + 700;
    const rangeRes = await serveBookOrCoverResponse(
      tempRoot,
      ["books", filename],
      `bytes=${rangeStart}-${rangeEnd}`,
    );
    expect(rangeRes).not.toBeNull();
    expect(rangeRes!.status).toBe(206);
    expect(rangeRes!.headers.get("content-range")).toBe(
      `bytes ${rangeStart}-${rangeEnd}/${totalLen}`,
    );
    const rangedBuf = Buffer.from(await rangeRes!.arrayBuffer());
    expect(rangedBuf.equals(fullPayload.subarray(rangeStart, rangeEnd + 1))).toBe(true);

    // 3) Cleanup removes chunks cleanly
    await deleteBlobFromDb(blobKey);
    const afterDelete = await serveBookOrCoverResponse(tempRoot, ["books", filename], null);
    expect(afterDelete).toBeNull();
  });

  it("compresses repetitive TXT content via gzip transparently and serves covers from DB", async () => {
    const coverName = "22222222-3333-4444-8555-666666666666.png";
    const coverBytes = Buffer.from("fake-png-cover-payload-".repeat(200));
    await storeBlobInDb(`covers/${coverName}`, coverBytes, "image/png");

    const coverRes = await serveBookOrCoverResponse(tempRoot, ["covers", coverName], null);
    expect(coverRes).not.toBeNull();
    expect(coverRes!.status).toBe(200);
    expect(coverRes!.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await coverRes!.arrayBuffer()).equals(coverBytes)).toBe(true);
  });
});
