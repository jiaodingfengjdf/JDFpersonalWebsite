import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { InStatement } from "@libsql/client/http";
import { desc, eq, isNull } from "drizzle-orm";
import { getDb, getLibsqlClient, isTursoConfigured } from "@/server/db/client";
import {
  assistantConversation,
  assistantMemory,
  assistantNote,
  assistantSkill,
  assistantTask,
} from "@/server/db/schema";
import type { AppDatabase } from "@/server/db/types";

const ASSISTANT_CLOUD_DDL_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS "assistant_conversation" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL DEFAULT '新对话',
  "summary" TEXT NOT NULL DEFAULT '',
  "messages_json" TEXT NOT NULL DEFAULT '[]',
  "titled" INTEGER NOT NULL DEFAULT 0,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
)`,
  `CREATE INDEX IF NOT EXISTS "idx_assistant_conv_updated" ON "assistant_conversation" ("updated_at")`,
  `CREATE TABLE IF NOT EXISTS "assistant_memory" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "text" TEXT NOT NULL,
  "tags_json" TEXT NOT NULL DEFAULT '[]',
  "source" TEXT NOT NULL DEFAULT 'auto',
  "hits" INTEGER NOT NULL DEFAULT 0,
  "last_used_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
)`,
  `CREATE INDEX IF NOT EXISTS "idx_assistant_mem_updated" ON "assistant_memory" ("updated_at")`,
  `CREATE TABLE IF NOT EXISTS "assistant_task" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'todo',
  "payload_json" TEXT NOT NULL DEFAULT '{}',
  "due_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
)`,
  `CREATE INDEX IF NOT EXISTS "idx_assistant_task_updated" ON "assistant_task" ("updated_at")`,
  `CREATE INDEX IF NOT EXISTS "idx_assistant_task_status_due" ON "assistant_task" ("status", "due_at")`,
  `CREATE TABLE IF NOT EXISTS "assistant_note" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "title" TEXT NOT NULL DEFAULT '',
  "text" TEXT NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "deleted_at" INTEGER
)`,
  `CREATE INDEX IF NOT EXISTS "idx_assistant_note_updated" ON "assistant_note" ("updated_at")`,
  `CREATE TABLE IF NOT EXISTS "assistant_skill" (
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
)`,
  `CREATE INDEX IF NOT EXISTS "idx_assistant_skill_updated" ON "assistant_skill" ("updated_at")`,
];

let ensured = false;
let ensuring: Promise<void> | null = null;

/**
 * 生产环境远程 Turso 首次读写自动幂等建表保护：
 * 在模块级 `ensured` 锁下通过 `getLibsqlClient().batch(..., "write")` 执行
 * `0030_assistant_cloud.sql` 全部 DDL 并写入 `__migrations` 记录。
 */
export async function ensureAssistantCloudTables(): Promise<void> {
  if (ensured || !isTursoConfigured()) return;
  if (ensuring) return ensuring;

  ensuring = (async () => {
    const client = getLibsqlClient();
    let sha256 = "";
    try {
      const migrationFile = path.join(
        process.cwd(),
        "server/db/migrations/0030_assistant_cloud.sql",
      );
      const sqlContent = fs.readFileSync(migrationFile, "utf8");
      sha256 = crypto.createHash("sha256").update(sqlContent).digest("hex");
    } catch {
      sha256 = crypto
        .createHash("sha256")
        .update(ASSISTANT_CLOUD_DDL_STATEMENTS.join(";\n"))
        .digest("hex");
    }

    const statements: InStatement[] = [
      `CREATE TABLE IF NOT EXISTS "__migrations" (
        "filename" TEXT PRIMARY KEY NOT NULL,
        "sha256" TEXT NOT NULL,
        "applied_at" INTEGER NOT NULL
      )`,
      ...ASSISTANT_CLOUD_DDL_STATEMENTS,
      {
        sql: 'INSERT OR IGNORE INTO "__migrations" ("filename", "sha256", "applied_at") VALUES (?, ?, ?)',
        args: ["0030_assistant_cloud.sql", sha256, Date.now()],
      },
    ];

    await client.batch(statements, "write");
    ensured = true;
  })().finally(() => {
    ensuring = null;
  });

  return ensuring;
}

export function resetAssistantCloudTablesEnsuredForTest(): void {
  ensured = false;
  ensuring = null;
}

/* ------------------------------------------------------------------ */
/* 前后端对齐的跨端同步实体契约                                        */
/* ------------------------------------------------------------------ */

export interface CloudConversation {
  id: string;
  title: string;
  summary?: string;
  createdAt: number;
  updatedAt: number;
  messages: unknown[];
  titled?: boolean;
}

export interface CloudMemory {
  id: string;
  text: string;
  tags: string[];
  source: "auto" | "user";
  hits: number;
  lastUsedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface CloudTask {
  id: string;
  title: string;
  status: "todo" | "doing" | "done";
  notes?: string;
  dueAt?: number;
  reminderAt?: number;
  notified?: boolean;
  recurrence?: unknown;
  lastCompletedAt?: number;
  snoozeMinutes?: number;
  subtasks?: unknown[];
  createdAt: number;
  updatedAt: number;
}

export interface CloudNote {
  id: string;
  title: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

export interface CloudSkill {
  id: string;
  name: string;
  emoji: string;
  when: string;
  steps: string;
  builtin?: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt?: number;
}

export interface CloudStateSnapshot {
  conversations: CloudConversation[];
  memories: CloudMemory[];
  tasks: CloudTask[];
  notes: CloudNote[];
  skills: CloudSkill[];
  syncedAt: number;
}

export interface CloudSyncInput {
  conversations?: unknown[];
  deletedConversationIds?: unknown[];
  memories?: unknown[];
  deletedMemoryIds?: unknown[];
  tasks?: unknown[];
  deletedTaskIds?: unknown[];
  notes?: unknown[];
  deletedNoteIds?: unknown[];
  skills?: unknown[];
  deletedSkillIds?: unknown[];
}

export interface CloudSyncResponse extends CloudStateSnapshot {
  ok: true;
}

/* ------------------------------------------------------------------ */
/* 安全序列化 / 反序列化工具                                            */
/* ------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function safeJsonArray(raw: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeJsonStringArray(raw: string): string[] {
  return safeJsonArray(raw).filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  );
}

function safeJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return asRecord(parsed);
  } catch {
    return {};
  }
}

function toTimestamp(value: unknown, fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : fallback;
}

function toOptionalTimestamp(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : undefined;
}

function toIdSet(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  const ids = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string" && item.trim().length > 0 && item.length <= 160) {
      ids.add(item.trim());
    }
  }
  return ids;
}

function deriveConversationSummary(messages: unknown[], explicit?: unknown): string {
  if (typeof explicit === "string" && explicit.trim()) {
    return explicit.trim().slice(0, 200);
  }
  for (const msg of messages) {
    const obj = asRecord(msg);
    if (obj.role === "user" && !obj.hidden && typeof obj.text === "string" && obj.text.trim()) {
      return obj.text.replace(/\s+/g, " ").trim().slice(0, 120);
    }
  }
  return "";
}

function shouldApplyLww(
  existing: { updatedAt: number; deletedAt: number | null } | undefined,
  incomingUpdatedAt: number,
): boolean {
  if (!existing) return true;
  if (existing.deletedAt !== null && existing.deletedAt >= incomingUpdatedAt) {
    return false;
  }
  return incomingUpdatedAt >= existing.updatedAt;
}

/* ------------------------------------------------------------------ */
/* 数据库行 -> 前端实体还原                                             */
/* ------------------------------------------------------------------ */

function toConversationView(row: typeof assistantConversation.$inferSelect): CloudConversation {
  return {
    id: row.id,
    title: row.title || "新对话",
    summary: row.summary || "",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    messages: safeJsonArray(row.messagesJson),
    ...(row.titled ? { titled: true } : {}),
  };
}

function toMemoryView(row: typeof assistantMemory.$inferSelect): CloudMemory {
  return {
    id: row.id,
    text: row.text,
    tags: safeJsonStringArray(row.tagsJson),
    source: row.source === "user" ? "user" : "auto",
    hits: row.hits ?? 0,
    ...(row.lastUsedAt != null ? { lastUsedAt: row.lastUsedAt } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toTaskView(row: typeof assistantTask.$inferSelect): CloudTask {
  const payload = safeJsonObject(row.payloadJson);
  const status =
    row.status === "doing" || row.status === "done" ? row.status : "todo";
  const task: CloudTask = {
    id: row.id,
    title: row.title,
    status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (typeof payload.notes === "string" && payload.notes) task.notes = payload.notes;
  const dueAt = row.dueAt ?? toOptionalTimestamp(payload.dueAt);
  if (dueAt !== undefined) task.dueAt = dueAt;
  const reminderAt = toOptionalTimestamp(payload.reminderAt);
  if (reminderAt !== undefined) task.reminderAt = reminderAt;
  if (typeof payload.notified === "boolean") task.notified = payload.notified;
  if (payload.recurrence && typeof payload.recurrence === "object") {
    task.recurrence = payload.recurrence;
  }
  const lastCompletedAt = toOptionalTimestamp(payload.lastCompletedAt);
  if (lastCompletedAt !== undefined) task.lastCompletedAt = lastCompletedAt;
  if (typeof payload.snoozeMinutes === "number" && Number.isFinite(payload.snoozeMinutes)) {
    task.snoozeMinutes = payload.snoozeMinutes;
  }
  if (Array.isArray(payload.subtasks)) task.subtasks = payload.subtasks;
  return task;
}

function toNoteView(row: typeof assistantNote.$inferSelect): CloudNote {
  return {
    id: row.id,
    title: row.title ?? "",
    text: row.text,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSkillView(row: typeof assistantSkill.$inferSelect): CloudSkill {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji || "✨",
    when: row.whenText ?? "",
    steps: row.stepsText ?? "",
    ...(row.builtin ? { builtin: true } : {}),
    enabled: Boolean(row.enabled),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/* ------------------------------------------------------------------ */
/* 读取与增量 LWW 同步                                                  */
/* ------------------------------------------------------------------ */

export async function getCloudState(
  db: AppDatabase = getDb(),
): Promise<CloudStateSnapshot> {
  await ensureAssistantCloudTables();

  const [convRows, memRows, taskRows, noteRows, skillRows] = await Promise.all([
    db
      .select()
      .from(assistantConversation)
      .where(isNull(assistantConversation.deletedAt))
      .orderBy(desc(assistantConversation.updatedAt)),
    db
      .select()
      .from(assistantMemory)
      .where(isNull(assistantMemory.deletedAt))
      .orderBy(desc(assistantMemory.updatedAt)),
    db
      .select()
      .from(assistantTask)
      .where(isNull(assistantTask.deletedAt))
      .orderBy(desc(assistantTask.updatedAt)),
    db
      .select()
      .from(assistantNote)
      .where(isNull(assistantNote.deletedAt))
      .orderBy(desc(assistantNote.updatedAt)),
    db
      .select()
      .from(assistantSkill)
      .where(isNull(assistantSkill.deletedAt))
      .orderBy(desc(assistantSkill.updatedAt)),
  ]);

  return {
    conversations: convRows.map(toConversationView),
    memories: memRows.map(toMemoryView),
    tasks: taskRows.map(toTaskView),
    notes: noteRows.map(toNoteView),
    skills: skillRows.map(toSkillView),
    syncedAt: Date.now(),
  };
}

export async function syncCloudState(
  rawInput: CloudSyncInput | Record<string, unknown>,
  db: AppDatabase = getDb(),
): Promise<CloudSyncResponse> {
  await ensureAssistantCloudTables();

  const input = asRecord(rawInput) as CloudSyncInput;
  const now = Date.now();

  const deletedConvIds = toIdSet(input.deletedConversationIds);
  const deletedMemIds = toIdSet(input.deletedMemoryIds);
  const deletedTaskIds = toIdSet(input.deletedTaskIds);
  const deletedNoteIds = toIdSet(input.deletedNoteIds);
  const deletedSkillIds = toIdSet(input.deletedSkillIds);

  // 1. 会话 LWW Upsert + 软删除
  if (Array.isArray(input.conversations)) {
    for (const raw of input.conversations) {
      const item = asRecord(raw);
      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!id || id.length > 160 || deletedConvIds.has(id)) continue;

      const updatedAt = toTimestamp(item.updatedAt, now);
      const createdAt = toTimestamp(item.createdAt, updatedAt);
      const [existing] = await db
        .select({
          updatedAt: assistantConversation.updatedAt,
          deletedAt: assistantConversation.deletedAt,
        })
        .from(assistantConversation)
        .where(eq(assistantConversation.id, id))
        .limit(1);

      if (!shouldApplyLww(existing, updatedAt)) continue;

      const messages = Array.isArray(item.messages) ? item.messages : [];
      const title =
        (typeof item.title === "string" ? item.title.trim() : "").slice(0, 200) ||
        "新对话";
      const summary = deriveConversationSummary(messages, item.summary);
      const messagesJson = JSON.stringify(messages);
      const titled = Boolean(item.titled);

      await db
        .insert(assistantConversation)
        .values({
          id,
          title,
          summary,
          messagesJson,
          titled,
          createdAt,
          updatedAt,
          deletedAt: null,
        })
        .onConflictDoUpdate({
          target: assistantConversation.id,
          set: {
            title,
            summary,
            messagesJson,
            titled,
            updatedAt,
            deletedAt: null,
          },
        });
    }
  }

  for (const id of deletedConvIds) {
    const delAt = Date.now();
    await db
      .insert(assistantConversation)
      .values({
        id,
        title: "已删除对话",
        summary: "",
        messagesJson: "[]",
        titled: false,
        createdAt: delAt,
        updatedAt: delAt,
        deletedAt: delAt,
      })
      .onConflictDoUpdate({
        target: assistantConversation.id,
        set: { deletedAt: delAt, updatedAt: delAt },
      });
  }

  // 2. 长期记忆 LWW Upsert + 软删除
  if (Array.isArray(input.memories)) {
    for (const raw of input.memories) {
      const item = asRecord(raw);
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const text = typeof item.text === "string" ? item.text.trim().slice(0, 1000) : "";
      if (!id || id.length > 160 || !text || deletedMemIds.has(id)) continue;

      const updatedAt = toTimestamp(item.updatedAt, now);
      const createdAt = toTimestamp(item.createdAt, updatedAt);
      const [existing] = await db
        .select({
          updatedAt: assistantMemory.updatedAt,
          deletedAt: assistantMemory.deletedAt,
        })
        .from(assistantMemory)
        .where(eq(assistantMemory.id, id))
        .limit(1);

      if (!shouldApplyLww(existing, updatedAt)) continue;

      const tags = Array.isArray(item.tags)
        ? item.tags
            .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
            .map((t) => t.trim().slice(0, 24))
            .slice(0, 8)
        : [];
      const source = item.source === "user" ? "user" : "auto";
      const hits =
        typeof item.hits === "number" && Number.isFinite(item.hits) && item.hits >= 0
          ? Math.round(item.hits)
          : 0;
      const lastUsedAt = toOptionalTimestamp(item.lastUsedAt) ?? null;

      await db
        .insert(assistantMemory)
        .values({
          id,
          text,
          tagsJson: JSON.stringify(tags),
          source,
          hits,
          lastUsedAt,
          createdAt,
          updatedAt,
          deletedAt: null,
        })
        .onConflictDoUpdate({
          target: assistantMemory.id,
          set: {
            text,
            tagsJson: JSON.stringify(tags),
            source,
            hits,
            lastUsedAt,
            updatedAt,
            deletedAt: null,
          },
        });
    }
  }

  for (const id of deletedMemIds) {
    const delAt = Date.now();
    await db
      .insert(assistantMemory)
      .values({
        id,
        text: "",
        tagsJson: "[]",
        source: "auto",
        hits: 0,
        lastUsedAt: null,
        createdAt: delAt,
        updatedAt: delAt,
        deletedAt: delAt,
      })
      .onConflictDoUpdate({
        target: assistantMemory.id,
        set: { deletedAt: delAt, updatedAt: delAt },
      });
  }

  // 3. 待办任务 LWW Upsert + 软删除
  if (Array.isArray(input.tasks)) {
    for (const raw of input.tasks) {
      const item = asRecord(raw);
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const title = typeof item.title === "string" ? item.title.trim().slice(0, 200) : "";
      if (!id || id.length > 160 || !title || deletedTaskIds.has(id)) continue;

      const updatedAt = toTimestamp(item.updatedAt, now);
      const createdAt = toTimestamp(item.createdAt, updatedAt);
      const [existing] = await db
        .select({
          updatedAt: assistantTask.updatedAt,
          deletedAt: assistantTask.deletedAt,
        })
        .from(assistantTask)
        .where(eq(assistantTask.id, id))
        .limit(1);

      if (!shouldApplyLww(existing, updatedAt)) continue;

      const status =
        item.status === "doing" || item.status === "done" ? item.status : "todo";
      const dueAt = toOptionalTimestamp(item.dueAt) ?? null;
      const payloadJson = JSON.stringify({
        notes: typeof item.notes === "string" ? item.notes : undefined,
        reminderAt: toOptionalTimestamp(item.reminderAt),
        notified: typeof item.notified === "boolean" ? item.notified : undefined,
        recurrence:
          item.recurrence && typeof item.recurrence === "object"
            ? item.recurrence
            : undefined,
        lastCompletedAt: toOptionalTimestamp(item.lastCompletedAt),
        snoozeMinutes:
          typeof item.snoozeMinutes === "number" && Number.isFinite(item.snoozeMinutes)
            ? item.snoozeMinutes
            : undefined,
        subtasks: Array.isArray(item.subtasks) ? item.subtasks : undefined,
      });

      await db
        .insert(assistantTask)
        .values({
          id,
          title,
          status,
          payloadJson,
          dueAt,
          createdAt,
          updatedAt,
          deletedAt: null,
        })
        .onConflictDoUpdate({
          target: assistantTask.id,
          set: {
            title,
            status,
            payloadJson,
            dueAt,
            updatedAt,
            deletedAt: null,
          },
        });
    }
  }

  for (const id of deletedTaskIds) {
    const delAt = Date.now();
    await db
      .insert(assistantTask)
      .values({
        id,
        title: "",
        status: "done",
        payloadJson: "{}",
        dueAt: null,
        createdAt: delAt,
        updatedAt: delAt,
        deletedAt: delAt,
      })
      .onConflictDoUpdate({
        target: assistantTask.id,
        set: { deletedAt: delAt, updatedAt: delAt },
      });
  }

  // 4. 随手笔记 LWW Upsert + 软删除
  if (Array.isArray(input.notes)) {
    for (const raw of input.notes) {
      const item = asRecord(raw);
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const text = typeof item.text === "string" ? item.text.trim().slice(0, 50_000) : "";
      if (!id || id.length > 160 || !text || deletedNoteIds.has(id)) continue;

      const updatedAt = toTimestamp(item.updatedAt, now);
      const createdAt = toTimestamp(item.createdAt, updatedAt);
      const [existing] = await db
        .select({
          updatedAt: assistantNote.updatedAt,
          deletedAt: assistantNote.deletedAt,
        })
        .from(assistantNote)
        .where(eq(assistantNote.id, id))
        .limit(1);

      if (!shouldApplyLww(existing, updatedAt)) continue;

      const title =
        (typeof item.title === "string" ? item.title.trim() : "").slice(0, 200) ||
        text.slice(0, 20) ||
        "未命名笔记";

      await db
        .insert(assistantNote)
        .values({
          id,
          title,
          text,
          createdAt,
          updatedAt,
          deletedAt: null,
        })
        .onConflictDoUpdate({
          target: assistantNote.id,
          set: {
            title,
            text,
            updatedAt,
            deletedAt: null,
          },
        });
    }
  }

  for (const id of deletedNoteIds) {
    const delAt = Date.now();
    await db
      .insert(assistantNote)
      .values({
        id,
        title: "",
        text: "",
        createdAt: delAt,
        updatedAt: delAt,
        deletedAt: delAt,
      })
      .onConflictDoUpdate({
        target: assistantNote.id,
        set: { deletedAt: delAt, updatedAt: delAt },
      });
  }

  // 5. 自定义技能 LWW Upsert + 软删除
  if (Array.isArray(input.skills)) {
    for (const raw of input.skills) {
      const item = asRecord(raw);
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const name = typeof item.name === "string" ? item.name.trim().slice(0, 80) : "";
      if (!id || id.length > 160 || !name || deletedSkillIds.has(id)) continue;

      const createdAt = toTimestamp(item.createdAt, 0);
      const updatedAt = toTimestamp(item.updatedAt, createdAt || now);
      const [existing] = await db
        .select({
          updatedAt: assistantSkill.updatedAt,
          deletedAt: assistantSkill.deletedAt,
        })
        .from(assistantSkill)
        .where(eq(assistantSkill.id, id))
        .limit(1);

      if (!shouldApplyLww(existing, updatedAt)) continue;

      const emoji =
        (typeof item.emoji === "string" ? item.emoji.trim() : "").slice(0, 12) || "✨";
      const whenText = (typeof item.when === "string" ? item.when.trim() : "").slice(0, 600);
      const stepsText = (typeof item.steps === "string" ? item.steps.trim() : "").slice(0, 3000);
      const enabled = item.enabled !== false;
      const builtin = Boolean(item.builtin);

      await db
        .insert(assistantSkill)
        .values({
          id,
          name,
          emoji,
          whenText,
          stepsText,
          enabled,
          builtin,
          createdAt,
          updatedAt,
          deletedAt: null,
        })
        .onConflictDoUpdate({
          target: assistantSkill.id,
          set: {
            name,
            emoji,
            whenText,
            stepsText,
            enabled,
            builtin,
            updatedAt,
            deletedAt: null,
          },
        });
    }
  }

  for (const id of deletedSkillIds) {
    const delAt = Date.now();
    await db
      .insert(assistantSkill)
      .values({
        id,
        name: "",
        emoji: "✨",
        whenText: "",
        stepsText: "",
        enabled: false,
        builtin: false,
        createdAt: delAt,
        updatedAt: delAt,
        deletedAt: delAt,
      })
      .onConflictDoUpdate({
        target: assistantSkill.id,
        set: { deletedAt: delAt, updatedAt: delAt },
      });
  }

  const latest = await getCloudState(db);
  return { ok: true, ...latest };
}
