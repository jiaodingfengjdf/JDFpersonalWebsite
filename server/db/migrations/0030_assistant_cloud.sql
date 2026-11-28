-- 站长私人 AI 助理跨端漫游存储表（会话、长期记忆、待办任务、灵感笔记、自定义技能）
CREATE TABLE IF NOT EXISTS "assistant_conversation" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL DEFAULT '新对话',
  "summary" TEXT NOT NULL DEFAULT '',
  "messages_json" TEXT NOT NULL DEFAULT '[]',
  "titled" INTEGER NOT NULL DEFAULT 0,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
);
CREATE INDEX IF NOT EXISTS "idx_assistant_conv_updated" ON "assistant_conversation" ("updated_at");

CREATE TABLE IF NOT EXISTS "assistant_memory" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "text" TEXT NOT NULL,
  "tags_json" TEXT NOT NULL DEFAULT '[]',
  "source" TEXT NOT NULL DEFAULT 'auto',
  "hits" INTEGER NOT NULL DEFAULT 0,
  "last_used_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
);
CREATE INDEX IF NOT EXISTS "idx_assistant_mem_updated" ON "assistant_memory" ("updated_at");

CREATE TABLE IF NOT EXISTS "assistant_task" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'todo',
  "payload_json" TEXT NOT NULL DEFAULT '{}',
  "due_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
);
CREATE INDEX IF NOT EXISTS "idx_assistant_task_updated" ON "assistant_task" ("updated_at");
CREATE INDEX IF NOT EXISTS "idx_assistant_task_status_due" ON "assistant_task" ("status", "due_at");

CREATE TABLE IF NOT EXISTS "assistant_note" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL DEFAULT '',
  "text" TEXT NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
);
CREATE INDEX IF NOT EXISTS "idx_assistant_note_updated" ON "assistant_note" ("updated_at");

CREATE TABLE IF NOT EXISTS "assistant_skill" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "name" TEXT NOT NULL,
  "emoji" TEXT NOT NULL DEFAULT '✨',
  "when_text" TEXT NOT NULL DEFAULT '',
  "steps_text" TEXT NOT NULL DEFAULT '',
  "enabled" INTEGER NOT NULL DEFAULT 1,
  "builtin" INTEGER NOT NULL DEFAULT 0,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
);
CREATE INDEX IF NOT EXISTS "idx_assistant_skill_updated" ON "assistant_skill" ("updated_at");
