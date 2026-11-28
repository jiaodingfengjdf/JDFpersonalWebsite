-- Persistent chunked storage for library books (EPUB/TXT up to 50MB) and covers
-- so uploads bypass Vercel's 4.5MB request/response body cap and survive serverless cold starts.
CREATE TABLE IF NOT EXISTS "library_blob_chunk" (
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
);

CREATE UNIQUE INDEX IF NOT EXISTS "idx_library_blob_key_chunk" ON "library_blob_chunk" ("blob_key", "chunk_index");
CREATE INDEX IF NOT EXISTS "idx_library_blob_committed_created" ON "library_blob_chunk" ("committed", "created_at");
