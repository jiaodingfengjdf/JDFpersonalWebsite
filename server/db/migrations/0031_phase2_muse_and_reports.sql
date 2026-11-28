-- Phase 2: Muse 自进化私人智能体内核（SOUL / 轨迹反思 / Sentinel 外链审批）与量化周报、投研复盘表
CREATE TABLE IF NOT EXISTS "agent_soul" (
  "id" INTEGER PRIMARY KEY NOT NULL,
  "persona_json" TEXT NOT NULL DEFAULT '{}',
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS "agent_trajectory" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "conversation_id" TEXT NOT NULL DEFAULT '',
  "user_prompt" TEXT NOT NULL,
  "tools_json" TEXT NOT NULL DEFAULT '[]',
  "assistant_excerpt" TEXT NOT NULL DEFAULT '',
  "feedback" INTEGER NOT NULL DEFAULT 0,
  "reflected" INTEGER NOT NULL DEFAULT 0,
  "lesson" TEXT NOT NULL DEFAULT '',
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_agent_traj_reflected" ON "agent_trajectory" ("reflected", "created_at");
CREATE INDEX IF NOT EXISTS "idx_agent_traj_conv" ON "agent_trajectory" ("conversation_id");

CREATE TABLE IF NOT EXISTS "agent_approval" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "tool" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "args_json" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "token_hash" TEXT NOT NULL,
  "expires_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "resolved_at" INTEGER
);
CREATE INDEX IF NOT EXISTS "idx_agent_approval_status" ON "agent_approval" ("status", "expires_at");

CREATE TABLE IF NOT EXISTS "life_report" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  "period_key" TEXT NOT NULL UNIQUE,
  "kind" TEXT NOT NULL DEFAULT 'weekly',
  "title" TEXT NOT NULL,
  "metrics_json" TEXT NOT NULL DEFAULT '{}',
  "narrative" TEXT NOT NULL DEFAULT '',
  "is_public" INTEGER NOT NULL DEFAULT 1,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_life_report_kind_period" ON "life_report" ("kind", "period_key");

CREATE TABLE IF NOT EXISTS "investment_memo" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  "watch_id" INTEGER NOT NULL,
  "action" TEXT NOT NULL DEFAULT 'note',
  "price" REAL,
  "note" TEXT NOT NULL,
  "post_slug" TEXT NOT NULL DEFAULT '',
  "occurred_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_investment_memo_watch" ON "investment_memo" ("watch_id", "occurred_at");
