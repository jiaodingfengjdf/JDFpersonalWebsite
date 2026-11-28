import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { InStatement } from "@libsql/client/http";
import { and, desc, eq, isNotNull, isNull, like, lte, ne } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb, getLibsqlClient, isTursoConfigured } from "@/server/db/client";
import {
  agentApproval,
  agentSoul,
  agentTrajectory,
  assistantMemory,
  assistantSkill,
  assistantTask,
  siteConfig,
} from "@/server/db/schema";
import type { AppDatabase } from "@/server/db/types";
import { env } from "@/server/env";
import { errors } from "@/server/http/errors";
import { createLedgerService } from "@/server/modules/ledger";
import { CHANNEL_TYPES } from "@/server/modules/notifications/contracts";
import { createNotificationsService } from "@/server/modules/notifications/service";
import { executeServerTool } from "./registry";
import { loadAssistantRuntimeConfig } from "./service";
import {
  ensureAssistantCloudTables,
  type CloudMemory,
  type CloudSkill,
} from "./sync";

/* ------------------------------------------------------------------ */
/* 幂等建表保护：0031_phase2_muse_and_reports.sql                      */
/* ------------------------------------------------------------------ */

const MUSE_DDL_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS "agent_soul" (
  "id" INTEGER PRIMARY KEY NOT NULL,
  "persona_json" TEXT NOT NULL DEFAULT '{}',
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_at" INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS "agent_trajectory" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "conversation_id" TEXT NOT NULL DEFAULT '',
  "user_prompt" TEXT NOT NULL,
  "tools_json" TEXT NOT NULL DEFAULT '[]',
  "assistant_excerpt" TEXT NOT NULL DEFAULT '',
  "feedback" INTEGER NOT NULL DEFAULT 0,
  "reflected" INTEGER NOT NULL DEFAULT 0,
  "lesson" TEXT NOT NULL DEFAULT '',
  "created_at" INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS "idx_agent_traj_reflected" ON "agent_trajectory" ("reflected", "created_at")`,
  `CREATE INDEX IF NOT EXISTS "idx_agent_traj_conv" ON "agent_trajectory" ("conversation_id")`,
  `CREATE TABLE IF NOT EXISTS "agent_approval" (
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
)`,
  `CREATE INDEX IF NOT EXISTS "idx_agent_approval_status" ON "agent_approval" ("status", "expires_at")`,
  `CREATE TABLE IF NOT EXISTS "life_report" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  "period_key" TEXT NOT NULL UNIQUE,
  "kind" TEXT NOT NULL DEFAULT 'weekly',
  "title" TEXT NOT NULL,
  "metrics_json" TEXT NOT NULL DEFAULT '{}',
  "narrative" TEXT NOT NULL DEFAULT '',
  "is_public" INTEGER NOT NULL DEFAULT 1,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS "idx_life_report_kind_period" ON "life_report" ("kind", "period_key")`,
  `CREATE TABLE IF NOT EXISTS "investment_memo" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  "watch_id" INTEGER NOT NULL,
  "action" TEXT NOT NULL DEFAULT 'note',
  "price" REAL,
  "note" TEXT NOT NULL,
  "post_slug" TEXT NOT NULL DEFAULT '',
  "occurred_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS "idx_investment_memo_watch" ON "investment_memo" ("watch_id", "occurred_at")`,
];

let museEnsured = false;
let museEnsuring: Promise<void> | null = null;

/**
 * 远程 Turso 首次读写自动幂等建表保护：
 * 在模块级 Promise 防并发锁下通过 `getLibsqlClient().batch(..., "write")`
 * 执行 `0031_phase2_muse_and_reports.sql` 全部建表/索引语句并写入 `__migrations`。
 */
export async function ensureMuseTables(): Promise<void> {
  if (museEnsured || !isTursoConfigured()) return;
  if (museEnsuring) return museEnsuring;

  museEnsuring = (async () => {
    const client = getLibsqlClient();
    let sha256 = "";
    try {
      const migrationFile = path.join(
        process.cwd(),
        "server/db/migrations/0031_phase2_muse_and_reports.sql",
      );
      const sqlContent = fs.readFileSync(migrationFile, "utf8");
      sha256 = crypto.createHash("sha256").update(sqlContent).digest("hex");
    } catch {
      sha256 = crypto
        .createHash("sha256")
        .update(MUSE_DDL_STATEMENTS.join(";\n"))
        .digest("hex");
    }

    const statements: InStatement[] = [
      `CREATE TABLE IF NOT EXISTS "__migrations" (
        "filename" TEXT PRIMARY KEY NOT NULL,
        "sha256" TEXT NOT NULL,
        "applied_at" INTEGER NOT NULL
      )`,
      ...MUSE_DDL_STATEMENTS,
      {
        sql: 'INSERT OR IGNORE INTO "__migrations" ("filename", "sha256", "applied_at") VALUES (?, ?, ?)',
        args: ["0031_phase2_muse_and_reports.sql", sha256, Date.now()],
      },
    ];

    await client.batch(statements, "write");
    museEnsured = true;
  })().finally(() => {
    museEnsuring = null;
  });

  return museEnsuring;
}

export function resetMuseTablesEnsuredForTest(): void {
  museEnsured = false;
  museEnsuring = null;
}

/* ------------------------------------------------------------------ */
/* 核心类型契约                                                        */
/* ------------------------------------------------------------------ */

export interface MuseSoul {
  identity: string;
  principles: string[];
  focusAreas: string[];
  quietHours: string;
  briefingHour: number;
  riskPreference: string;
  learnedTraits: string[];
}

export interface MuseSoulView extends MuseSoul {
  version: number;
  updatedAt: number;
}

export interface MuseTrajectory {
  id: string;
  conversationId: string;
  userPrompt: string;
  tools: string[];
  assistantExcerpt: string;
  feedback: -1 | 0 | 1;
  reflected: boolean;
  lesson: string;
  createdAt: number;
}

export interface RecordTrajectoryInput {
  id?: string;
  conversationId: string;
  userPrompt: string;
  tools: string[];
  assistantExcerpt: string;
}

export interface MuseReflectionResult {
  ok: true;
  processed: number;
  lessonsAdded: number;
  candidateSkillsAdded: number;
  soulUpdated: boolean;
}

export interface MuseHeartbeatTrigger {
  kind: "due_tasks" | "budget_warning" | "daily_briefing";
  summary: string;
  items: string[];
}

export interface MuseHeartbeatResult {
  ok: true;
  skipped?: "quiet_hours" | "no_triggers";
  triggers: MuseHeartbeatTrigger[];
  title?: string;
  body?: string;
  notified?: boolean;
}

export interface MuseApprovalView {
  id: string;
  tool: string;
  title: string;
  summary: string;
  args: Record<string, unknown>;
  status: "pending" | "approved" | "rejected" | "expired";
  expiresAt: number;
  createdAt: number;
  resolvedAt: number | null;
}

export interface SentinelApprovalCreated {
  approval: MuseApprovalView;
  rawToken: string;
  approveUrl: string;
  rejectUrl: string;
}

export interface SentinelApprovalResolution {
  ok: boolean;
  status: "approved" | "rejected" | "expired" | "already_resolved" | "invalid_token" | "not_found";
  message: string;
  approval: MuseApprovalView | null;
}

export interface MuseAdminDashboard {
  soul: MuseSoulView;
  trajectories: MuseTrajectory[];
  candidateSkills: CloudSkill[];
  strategicMemories: CloudMemory[];
  approvals: MuseApprovalView[];
}

export const DEFAULT_MUSE_SOUL: MuseSoul = {
  identity:
    "你是站长的自进化私人秘书与投研搭档 Muse，熟悉站长的个人网站运营、月度账本收支、持仓观察与待办节奏，沟通克制务实、结论先行。",
  principles: [
    "结论先行，拒绝空洞客套，所有建议必须给出明确依据或下一步可执行动作",
    "涉及资金记账、公开内容写入或外发通知时保持审慎，主动提示核对关键字段",
    "珍惜站长注意力，无实质增量信息时绝不制造噪音提醒",
  ],
  focusAreas: [
    "全站内容排期与运维健康",
    "月度分类预算与现金流纪律",
    "持仓标的估值异动与投研复盘",
    "关键待办事项闭环",
  ],
  quietHours: "23:00-07:30",
  briefingHour: 8,
  riskPreference: "稳健偏进取：严控回撤与冲动消费，重视安全边际与长期复利",
  learnedTraits: [],
};

const MUSE_SOUL_ROW_ID = 1;
const MUSE_LAST_BRIEFING_CONFIG_KEY = "private:muse_last_briefing_day";
const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* 内部辅助函数                                                        */
/* ------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function cleanStringArray(
  raw: unknown,
  fallback: string[],
  maxItems = 15,
  maxItemLen = 120,
): string[] {
  if (raw === undefined) return [...fallback];
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\n,，、;；]+/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().replace(/\s+/g, " ").slice(0, maxItemLen);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeQuietHours(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().replace(/\s+/g, "").replace("~", "-");
  if (/^(?:[01]?\d|2[0-3]):[0-5]\d-(?:[01]?\d|2[0-3]):[0-5]\d$/.test(trimmed)) {
    const [start, end] = trimmed.split("-");
    const padPart = (part: string) => {
      const [h, m] = part.split(":");
      return `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
    };
    return `${padPart(start)}-${padPart(end)}`;
  }
  return fallback;
}

function normalizeBriefingHour(raw: unknown, fallback: number): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(23, Math.max(0, Math.round(num)));
}

function normalizeSoulObject(raw: unknown, base: MuseSoul = DEFAULT_MUSE_SOUL): MuseSoul {
  const obj = asRecord(raw);
  const identity =
    typeof obj.identity === "string" && obj.identity.trim()
      ? obj.identity.trim().slice(0, 600)
      : base.identity;
  const riskPreference =
    typeof obj.riskPreference === "string" && obj.riskPreference.trim()
      ? obj.riskPreference.trim().slice(0, 300)
      : base.riskPreference;

  return {
    identity,
    principles: cleanStringArray(
      obj.principles !== undefined ? obj.principles : undefined,
      base.principles,
      10,
      160,
    ),
    focusAreas: cleanStringArray(
      obj.focusAreas !== undefined ? obj.focusAreas : undefined,
      base.focusAreas,
      12,
      80,
    ),
    quietHours: normalizeQuietHours(obj.quietHours, base.quietHours),
    briefingHour: normalizeBriefingHour(obj.briefingHour, base.briefingHour),
    riskPreference,
    learnedTraits: cleanStringArray(
      obj.learnedTraits !== undefined ? obj.learnedTraits : undefined,
      base.learnedTraits,
      15,
      120,
    ),
  };
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normalizeFeedback(value: unknown): -1 | 0 | 1 {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  if (num < 0) return -1;
  if (num > 0) return 1;
  return 0;
}

function normalizeApiRoot(baseUrl: string, fallback = "https://api.deepseek.com"): string {
  let root = (baseUrl || "").trim();
  if (!root) return fallback;
  if (!/^https?:\/\//i.test(root)) root = `https://${root}`;
  for (let i = 0; i < 8; i += 1) {
    const before = root;
    root = root.replace(/\/+$/, "");
    if (/\/v1$/i.test(root)) {
      root = root.slice(0, -3);
      continue;
    }
    if (/\/anthropic$/i.test(root)) {
      root = root.slice(0, -"/anthropic".length);
      continue;
    }
    root = root.replace(/\/+$/, "");
    if (root === before) break;
  }
  return root || fallback;
}

function getShanghaiClock(now: Date = new Date()): {
  todayKey: string;
  monthKey: string;
  hour: number;
  minute: number;
} {
  const shifted = new Date(now.getTime() + 8 * 3600_000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    todayKey: `${year}-${month}-${day}`,
    monthKey: `${year}-${month}`,
    hour,
    minute,
  };
}

export function isWithinQuietHours(
  quietHours: string,
  hour: number,
  minute: number,
): boolean {
  const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(
    (quietHours || "").trim().replace(/\s+/g, "").replace("~", "-"),
  );
  if (!match) return false;
  const startH = Number(match[1]);
  const startM = Number(match[2]);
  const endH = Number(match[3]);
  const endM = Number(match[4]);
  if (startH > 23 || endH > 23 || startM > 59 || endM > 59) return false;

  const startTotal = startH * 60 + startM;
  const endTotal = endH * 60 + endM;
  if (startTotal === endTotal) return false;

  const currentTotal = hour * 60 + minute;
  if (startTotal < endTotal) {
    return currentTotal >= startTotal && currentTotal < endTotal;
  }
  return currentTotal >= startTotal || currentTotal < endTotal;
}

async function callAnthropicMessagesText(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  userText: string;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const deepseekRoot = normalizeApiRoot(params.baseUrl, "https://api.deepseek.com");
  const endpoint = `${deepseekRoot}/anthropic/v1/messages`;
  const fetchFn = params.fetchImpl ?? fetch;

  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": params.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: params.model || "deepseek-chat",
      max_tokens: params.maxTokens ?? 1500,
      stream: false,
      thinking: { type: "disabled" },
      system: params.system,
      messages: [{ role: "user", content: [{ type: "text", text: params.userText }] }],
    }),
  });

  if (!response.ok) {
    throw new Error(`LLM request failed with HTTP ${response.status}`);
  }

  const data = asRecord(await response.json());
  const content = Array.isArray(data.content) ? data.content : [];
  const textParts: string[] = [];
  for (const block of content) {
    const obj = asRecord(block);
    if (obj.type === "text" && typeof obj.text === "string") {
      textParts.push(obj.text);
    }
  }
  if (textParts.length > 0) return textParts.join("\n").trim();
  if (typeof data.text === "string") return data.text.trim();
  return "";
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const direct = safeJsonParse(stripped);
  if (direct && typeof direct === "object" && !Array.isArray(direct)) {
    return direct as Record<string, unknown>;
  }
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const sub = safeJsonParse(stripped.slice(start, end + 1));
    if (sub && typeof sub === "object" && !Array.isArray(sub)) {
      return sub as Record<string, unknown>;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 1. SOUL 动态身份内核                                                */
/* ------------------------------------------------------------------ */

export async function getSoul(db: AppDatabase = getDb()): Promise<MuseSoulView> {
  await ensureMuseTables();

  const [existing] = await db
    .select()
    .from(agentSoul)
    .where(eq(agentSoul.id, MUSE_SOUL_ROW_ID))
    .limit(1);

  if (!existing) {
    const now = Date.now();
    await db
      .insert(agentSoul)
      .values({
        id: MUSE_SOUL_ROW_ID,
        personaJson: JSON.stringify(DEFAULT_MUSE_SOUL),
        version: 1,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: agentSoul.id });

    const [created] = await db
      .select()
      .from(agentSoul)
      .where(eq(agentSoul.id, MUSE_SOUL_ROW_ID))
      .limit(1);

    if (!created) {
      return { ...DEFAULT_MUSE_SOUL, version: 1, updatedAt: now };
    }
    const parsed = normalizeSoulObject(safeJsonParse(created.personaJson));
    return {
      ...parsed,
      version: created.version,
      updatedAt: created.updatedAt,
    };
  }

  const parsed = normalizeSoulObject(safeJsonParse(existing.personaJson));
  return {
    ...parsed,
    version: existing.version,
    updatedAt: existing.updatedAt,
  };
}

export async function updateSoul(
  patch: Partial<MuseSoul> | Record<string, unknown>,
  db: AppDatabase = getDb(),
): Promise<MuseSoulView> {
  await ensureMuseTables();
  const current = await getSoul(db);
  const currentBase: MuseSoul = {
    identity: current.identity,
    principles: current.principles,
    focusAreas: current.focusAreas,
    quietHours: current.quietHours,
    briefingHour: current.briefingHour,
    riskPreference: current.riskPreference,
    learnedTraits: current.learnedTraits,
  };

  const nextSoul = normalizeSoulObject(patch, currentBase);
  const nextVersion = current.version + 1;
  const now = Date.now();
  const personaJson = JSON.stringify(nextSoul);

  await db
    .insert(agentSoul)
    .values({
      id: MUSE_SOUL_ROW_ID,
      personaJson,
      version: nextVersion,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: agentSoul.id,
      set: {
        personaJson,
        version: nextVersion,
        updatedAt: now,
      },
    });

  return {
    ...nextSoul,
    version: nextVersion,
    updatedAt: now,
  };
}

export function formatSoulPrompt(soul: Partial<MuseSoul> | null | undefined): string {
  if (!soul) return "";
  const lines: string[] = ["## Muse 动态身份内核 (SOUL)"];
  if (soul.identity?.trim()) {
    lines.push(soul.identity.trim());
  }
  if (Array.isArray(soul.principles) && soul.principles.length > 0) {
    lines.push("### 核心行事原则");
    for (const p of soul.principles) {
      if (p?.trim()) lines.push(`- ${p.trim()}`);
    }
  }
  if (Array.isArray(soul.focusAreas) && soul.focusAreas.length > 0) {
    lines.push(`- 重点关注领域：${soul.focusAreas.join("、")}`);
  }
  if (soul.riskPreference?.trim()) {
    lines.push(`- 决策与风险偏好：${soul.riskPreference.trim()}`);
  }
  if (soul.quietHours?.trim()) {
    const bh =
      typeof soul.briefingHour === "number"
        ? `，每日早报时间 ${String(soul.briefingHour).padStart(2, "0")}:00`
        : "";
    lines.push(`- 作息边界：免打扰时段 ${soul.quietHours.trim()}${bh}`);
  }
  if (Array.isArray(soul.learnedTraits) && soul.learnedTraits.length > 0) {
    lines.push("### 已习得的站长习惯与偏好");
    for (const trait of soul.learnedTraits) {
      if (trait?.trim()) lines.push(`- ${trait.trim()}`);
    }
  }
  return lines.length > 1 ? lines.join("\n") : "";
}

/* ------------------------------------------------------------------ */
/* 2. 轨迹采集与正负反馈 (agent_trajectory)                            */
/* ------------------------------------------------------------------ */

function toTrajectoryView(row: typeof agentTrajectory.$inferSelect): MuseTrajectory {
  const parsedTools = safeJsonParse(row.toolsJson);
  const tools = Array.isArray(parsedTools)
    ? parsedTools.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : [];
  return {
    id: row.id,
    conversationId: row.conversationId,
    userPrompt: row.userPrompt,
    tools,
    assistantExcerpt: row.assistantExcerpt,
    feedback: normalizeFeedback(row.feedback),
    reflected: Boolean(row.reflected),
    lesson: row.lesson ?? "",
    createdAt: row.createdAt,
  };
}

export async function recordTrajectory(
  input: RecordTrajectoryInput,
  db: AppDatabase = getDb(),
): Promise<MuseTrajectory> {
  await ensureMuseTables();

  const id =
    (typeof input.id === "string" && input.id.trim().slice(0, 160)) ||
    `traj_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const conversationId =
    typeof input.conversationId === "string" ? input.conversationId.trim().slice(0, 160) : "";
  const userPrompt = (input.userPrompt ?? "").trim().slice(0, 2000) || "（空提问）";
  const assistantExcerpt = (input.assistantExcerpt ?? "").trim().slice(0, 2000);
  const tools = cleanStringArray(input.tools, [], 20, 80);
  const toolsJson = JSON.stringify(tools);
  const now = Date.now();

  await db
    .insert(agentTrajectory)
    .values({
      id,
      conversationId,
      userPrompt,
      toolsJson,
      assistantExcerpt,
      feedback: 0,
      reflected: false,
      lesson: "",
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: agentTrajectory.id,
      set: {
        conversationId,
        userPrompt,
        toolsJson,
        assistantExcerpt,
      },
    });

  const [saved] = await db
    .select()
    .from(agentTrajectory)
    .where(eq(agentTrajectory.id, id))
    .limit(1);

  return saved
    ? toTrajectoryView(saved)
    : {
        id,
        conversationId,
        userPrompt,
        tools,
        assistantExcerpt,
        feedback: 0,
        reflected: false,
        lesson: "",
        createdAt: now,
      };
}

export async function rateTrajectory(
  id: string,
  feedback: -1 | 0 | 1,
  db: AppDatabase = getDb(),
  conversationId?: string,
): Promise<MuseTrajectory | null> {
  await ensureMuseTables();

  const cleanId = (id || "").trim();
  const cleanConvId = (conversationId || "").trim();
  const normalizedFeedback = normalizeFeedback(feedback);

  let targetRow: typeof agentTrajectory.$inferSelect | undefined;
  if (cleanId) {
    const [byId] = await db
      .select()
      .from(agentTrajectory)
      .where(eq(agentTrajectory.id, cleanId))
      .limit(1);
    targetRow = byId;
  }

  if (!targetRow) {
    const lookupConv = cleanConvId || cleanId;
    if (!lookupConv) return null;
    const [byConv] = await db
      .select()
      .from(agentTrajectory)
      .where(eq(agentTrajectory.conversationId, lookupConv))
      .orderBy(desc(agentTrajectory.createdAt))
      .limit(1);
    targetRow = byConv;
  }

  if (!targetRow) return null;

  const patch: Partial<typeof agentTrajectory.$inferInsert> = {
    feedback: normalizedFeedback,
    ...(normalizedFeedback < 0 ? { reflected: false } : {}),
  };

  await db
    .update(agentTrajectory)
    .set(patch)
    .where(eq(agentTrajectory.id, targetRow.id));

  return toTrajectoryView({
    ...targetRow,
    ...patch,
  });
}

export async function listTrajectories(
  limit = 20,
  db: AppDatabase = getDb(),
): Promise<MuseTrajectory[]> {
  await ensureMuseTables();
  const bounded = Math.min(100, Math.max(1, Math.round(limit)));
  const rows = await db
    .select()
    .from(agentTrajectory)
    .orderBy(desc(agentTrajectory.createdAt))
    .limit(bounded);
  return rows.map(toTrajectoryView);
}

/* ------------------------------------------------------------------ */
/* 3. 盘后轨迹反思与技能自进化 (runMuseReflection)                     */
/* ------------------------------------------------------------------ */

interface ParsedReflectionOutput {
  strategicLessons: string[];
  learnedTraits: string[];
  candidateSkills: Array<{ name: string; when: string; steps: string }>;
  trajectoryLessons: Map<string, string>;
}

function buildHeuristicReflection(trajectories: MuseTrajectory[]): ParsedReflectionOutput {
  const strategicLessons: string[] = [];
  const learnedTraits: string[] = [];
  const candidateSkills: Array<{ name: string; when: string; steps: string }> = [];
  const trajectoryLessons = new Map<string, string>();

  const chainFreq = new Map<string, { tools: string[]; prompts: string[] }>();

  for (const traj of trajectories) {
    if (traj.feedback < 0) {
      const snippet = traj.userPrompt.slice(0, 28);
      const lesson = `针对「${snippet}」类请求收到负向反馈，后续应先核实全站实时数据并直接给出结构化结论。`;
      trajectoryLessons.set(traj.id, lesson);
      if (strategicLessons.length < 3) strategicLessons.push(lesson);
    } else if (traj.tools.length >= 2) {
      const chainKey = traj.tools.join(" -> ");
      const entry = chainFreq.get(chainKey) ?? { tools: traj.tools, prompts: [] };
      entry.prompts.push(traj.userPrompt);
      chainFreq.set(chainKey, entry);
      trajectoryLessons.set(
        traj.id,
        `成功串联工具链 [${chainKey}] 完成跨模块协作。`,
      );
    } else if (traj.feedback > 0) {
      trajectoryLessons.set(traj.id, "回答简洁直接，获站长正向认可，保持当前策略。");
    } else {
      trajectoryLessons.set(traj.id, "常规对话归档，无异常偏差。");
    }
  }

  for (const [, entry] of chainFreq) {
    if (candidateSkills.length >= 2) break;
    const label = entry.tools.slice(0, 3).join(" + ");
    candidateSkills.push({
      name: `组合工作流：${label}`.slice(0, 60),
      when: `当站长提出类似「${entry.prompts[0]?.slice(0, 36) ?? "跨模块综合查询"}」的多步需求时`,
      steps: entry.tools
        .map((t, idx) => `${idx + 1}. 按序调用 ${t} 获取或核验关键上下文数据`)
        .concat([`${entry.tools.length + 1}. 汇总各模块数据给出对比结论与下一步动作建议`])
        .join("；"),
    });
  }

  return {
    strategicLessons: strategicLessons.slice(0, 3),
    learnedTraits,
    candidateSkills: candidateSkills.slice(0, 2),
    trajectoryLessons,
  };
}

export async function runMuseReflection(
  options?: { limit?: number; fetchImpl?: typeof fetch },
  db: AppDatabase = getDb(),
): Promise<MuseReflectionResult> {
  await ensureMuseTables();
  await ensureAssistantCloudTables();

  const maxBatch = Math.min(8, Math.max(1, Math.round(options?.limit ?? 8)));
  const unreflectedRows = await db
    .select()
    .from(agentTrajectory)
    .where(eq(agentTrajectory.reflected, false))
    .orderBy(desc(agentTrajectory.createdAt))
    .limit(48);

  if (unreflectedRows.length === 0) {
    return {
      ok: true,
      processed: 0,
      lessonsAdded: 0,
      candidateSkillsAdded: 0,
      soulUpdated: false,
    };
  }

  const scored = unreflectedRows
    .map((row) => {
      const view = toTrajectoryView(row);
      const negBoost = view.feedback < 0 ? 10_000 : 0;
      const toolBoost = view.tools.length * 400;
      const lenBoost = Math.min(
        300,
        Math.floor((view.userPrompt.length + view.assistantExcerpt.length) / 8),
      );
      return { view, score: negBoost + toolBoost + lenBoost };
    })
    .sort((a, b) => b.score - a.score || b.view.createdAt - a.view.createdAt)
    .slice(0, maxBatch)
    .map((item) => item.view);

  const runtime = await loadAssistantRuntimeConfig(db);
  const currentSoul = await getSoul(db);

  let parsedOutput: ParsedReflectionOutput | null = null;

  if (runtime.apiKey) {
    try {
      const reflectionSystem = [
        "你是私人智能体 Muse 的盘后反思与自进化引擎。请严格只输出合法 JSON 对象，禁止输出 Markdown 代码块之外的任何解释。",
        "严禁生成任何可执行代码、脚本或源码修改指令；候选技能必须是纯自然语言声明式步骤。",
        "JSON 结构要求：",
        JSON.stringify({
          strategicLessons: ["最多3条可复用的回答/工具调用策略经验（每条<=80字）"],
          learnedTraits: ["新发现的站长稳定习惯或偏好（没有则[]，每条<=50字）"],
          candidateSkills: [
            {
              name: "声明式技能名称（<=24字）",
              when: "何时触发该组合技能（<=80字）",
              steps: "1. 第一步... 2. 第二步...（纯自然语言步骤）",
            },
          ],
          trajectoryLessons: [{ id: "轨迹ID", lesson: "一句话成败归因总结（<=60字）" }],
        }),
      ].join("\n");

      const trajectoryPayload = scored.map((t) => ({
        id: t.id,
        userPrompt: t.userPrompt.slice(0, 360),
        tools: t.tools,
        assistantExcerpt: t.assistantExcerpt.slice(0, 360),
        feedback: t.feedback,
      }));

      const rawText = await callAnthropicMessagesText({
        baseUrl: runtime.baseUrl,
        apiKey: runtime.apiKey,
        model: runtime.model,
        system: reflectionSystem,
        userText: `当前已习得习惯：${JSON.stringify(currentSoul.learnedTraits)}\n\n待反思对话轨迹（共 ${scored.length} 条）：\n${JSON.stringify(trajectoryPayload, null, 2)}`,
        maxTokens: 1600,
        fetchImpl: options?.fetchImpl,
      });

      const json = extractJsonObject(rawText);
      if (json) {
        const strategicLessons = cleanStringArray(json.strategicLessons, [], 3, 200);
        const learnedTraits = cleanStringArray(json.learnedTraits, [], 5, 100);
        const rawSkills = Array.isArray(json.candidateSkills) ? json.candidateSkills : [];
        const candidateSkills: Array<{ name: string; when: string; steps: string }> = [];
        for (const rawSkill of rawSkills) {
          if (candidateSkills.length >= 2) break;
          const obj = asRecord(rawSkill);
          const name = typeof obj.name === "string" ? obj.name.trim().slice(0, 80) : "";
          const when = typeof obj.when === "string" ? obj.when.trim().slice(0, 600) : "";
          const steps = typeof obj.steps === "string" ? obj.steps.trim().slice(0, 3000) : "";
          if (name && when && steps) {
            candidateSkills.push({ name, when, steps });
          }
        }

        const trajectoryLessons = new Map<string, string>();
        const rawTrajLessons = Array.isArray(json.trajectoryLessons)
          ? json.trajectoryLessons
          : [];
        for (const entry of rawTrajLessons) {
          const obj = asRecord(entry);
          const tid = typeof obj.id === "string" ? obj.id.trim() : "";
          const lesson = typeof obj.lesson === "string" ? obj.lesson.trim().slice(0, 240) : "";
          if (tid && lesson) trajectoryLessons.set(tid, lesson);
        }

        parsedOutput = {
          strategicLessons,
          learnedTraits,
          candidateSkills,
          trajectoryLessons,
        };
      }
    } catch {
      parsedOutput = null;
    }
  }

  if (!parsedOutput) {
    parsedOutput = buildHeuristicReflection(scored);
  }

  const now = Date.now();

  // 1) 写入最多 3 条可复用策略经验到 assistantMemory
  const existingMemRows = await db
    .select({ text: assistantMemory.text })
    .from(assistantMemory)
    .where(isNull(assistantMemory.deletedAt));
  const existingMemSet = new Set(
    existingMemRows.map((r) => r.text.trim().toLowerCase()),
  );

  let lessonsAdded = 0;
  for (const lesson of parsedOutput.strategicLessons.slice(0, 3)) {
    const clean = lesson.trim().slice(0, 500);
    if (!clean || existingMemSet.has(clean.toLowerCase())) continue;
    existingMemSet.add(clean.toLowerCase());
    await db.insert(assistantMemory).values({
      id: `mem_muse_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
      text: clean,
      tagsJson: JSON.stringify(["策略经验", "Muse反思"]),
      source: "auto",
      hits: 0,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    lessonsAdded += 1;
  }

  // 2) 合并新习得特征进 agentSoul.learnedTraits（去重，最多保留 15 条，version + 1）
  let soulUpdated = false;
  if (parsedOutput.learnedTraits.length > 0) {
    const existingLower = new Set(
      currentSoul.learnedTraits.map((t) => t.trim().toLowerCase()),
    );
    const freshTraits = parsedOutput.learnedTraits.filter(
      (t) => t.trim().length > 0 && !existingLower.has(t.trim().toLowerCase()),
    );
    if (freshTraits.length > 0) {
      const mergedTraits = [...currentSoul.learnedTraits, ...freshTraits].slice(-15);
      await updateSoul({ learnedTraits: mergedTraits }, db);
      soulUpdated = true;
    }
  }

  // 3) 合成最多 2 个候选声明式组合技能写入 assistantSkill（emoji: "🧬", enabled: false, builtin: false）
  const existingSkillRows = await db
    .select({ name: assistantSkill.name })
    .from(assistantSkill)
    .where(isNull(assistantSkill.deletedAt));
  const existingSkillNames = new Set(
    existingSkillRows.map((r) => r.name.trim().toLowerCase()),
  );

  let candidateSkillsAdded = 0;
  for (const cand of parsedOutput.candidateSkills.slice(0, 2)) {
    const cleanName = cand.name.trim().slice(0, 80);
    if (!cleanName || existingSkillNames.has(cleanName.toLowerCase())) continue;
    existingSkillNames.add(cleanName.toLowerCase());
    await db.insert(assistantSkill).values({
      id: `skill_muse_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
      name: cleanName,
      emoji: "🧬",
      whenText: cand.when.trim().slice(0, 600),
      stepsText: cand.steps.trim().slice(0, 3000),
      enabled: false,
      builtin: false,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    candidateSkillsAdded += 1;
  }

  // 4) 将处理过的轨迹标为 reflected = true 并写入一句话 lesson
  for (const traj of scored) {
    const lesson =
      parsedOutput.trajectoryLessons.get(traj.id) ||
      (traj.feedback < 0
        ? "已复盘负向反馈并沉淀改进经验。"
        : "已完成盘后轨迹复盘归档。");
    await db
      .update(agentTrajectory)
      .set({
        reflected: true,
        lesson: lesson.slice(0, 300),
      })
      .where(eq(agentTrajectory.id, traj.id));
  }

  return {
    ok: true,
    processed: scored.length,
    lessonsAdded,
    candidateSkillsAdded,
    soulUpdated,
  };
}

/* ------------------------------------------------------------------ */
/* 4. 两级省流主动巡检心跳 (runMuseHeartbeat)                          */
/* ------------------------------------------------------------------ */

async function readSiteConfigValue(
  key: string,
  db: AppDatabase,
): Promise<string | null> {
  const [row] = await db
    .select({ value: siteConfig.value })
    .from(siteConfig)
    .where(eq(siteConfig.key, key))
    .limit(1);
  return row?.value ?? null;
}

async function writeSiteConfigValue(
  key: string,
  value: string,
  description: string,
  db: AppDatabase,
): Promise<void> {
  const now = new Date();
  await db
    .insert(siteConfig)
    .values({
      key,
      value,
      description,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: siteConfig.key,
      set: {
        value,
        description,
        updatedAt: now,
      },
    });
}

export async function runMuseHeartbeat(
  options?: {
    force?: boolean;
    now?: Date;
    fetchImpl?: typeof fetch;
    liveQuotes?: boolean;
  },
  db: AppDatabase = getDb(),
): Promise<MuseHeartbeatResult> {
  await ensureMuseTables();
  await ensureAssistantCloudTables();

  const force = Boolean(options?.force);
  const nowDate = options?.now ?? new Date();
  const nowMs = nowDate.getTime();
  const clock = getShanghaiClock(nowDate);
  const soul = await getSoul(db);

  // L1-1: 免打扰时段检查（UTC+8）
  if (!force && isWithinQuietHours(soul.quietHours, clock.hour, clock.minute)) {
    return {
      ok: true,
      skipped: "quiet_hours",
      triggers: [],
    };
  }

  const triggers: MuseHeartbeatTrigger[] = [];

  // L1-2: 到期未完成待办任务检查
  const dueTaskRows = await db
    .select()
    .from(assistantTask)
    .where(
      and(
        isNull(assistantTask.deletedAt),
        ne(assistantTask.status, "done"),
        isNotNull(assistantTask.dueAt),
        lte(assistantTask.dueAt, nowMs),
      ),
    )
    .orderBy(desc(assistantTask.dueAt))
    .limit(10);

  if (dueTaskRows.length > 0) {
    triggers.push({
      kind: "due_tasks",
      summary: `${dueTaskRows.length} 项待办任务已到期`,
      items: dueTaskRows.map((t) => t.title),
    });
  }

  // L1-3: 当月账本分类预算 >= 85% 预警检查
  const ledgerSummary = await createLedgerService(db).summary(clock.monthKey);
  const nearLimitBudgets = ledgerSummary.budgets.filter(
    (b) => b.amount > 0 && b.spent / b.amount >= 0.85,
  );
  if (nearLimitBudgets.length > 0) {
    triggers.push({
      kind: "budget_warning",
      summary: `${nearLimitBudgets.length} 个预算分类已达 85% 警戒线`,
      items: nearLimitBudgets.map((b) => {
        const pct = Math.round((b.spent / b.amount) * 100);
        return `${b.category_name}：已支出 ¥${b.spent.toFixed(2)} / 预算 ¥${b.amount.toFixed(2)}（${pct}%）`;
      }),
    });
  }

  // L1-4: 每日早报时间窗检查
  const lastBriefingDay = await readSiteConfigValue(MUSE_LAST_BRIEFING_CONFIG_KEY, db);
  if (clock.hour === soul.briefingHour && lastBriefingDay !== clock.todayKey) {
    triggers.push({
      kind: "daily_briefing",
      summary: `${clock.todayKey} 每日早报窗口（${String(soul.briefingHour).padStart(2, "0")}:00）`,
      items: [`关注重点：${soul.focusAreas.join("、")}`],
    });
  }

  // 未命中任何规则且非强制触发 -> 零大模型 Token 消耗立即返回
  if (triggers.length === 0 && !force) {
    return {
      ok: true,
      skipped: "no_triggers",
      triggers: [],
    };
  }

  // L2: 认知合成与飞书推送
  const overviewRes = await executeServerTool(
    {
      name: "site_overview",
      input: {
        liveQuotes: options?.liveQuotes ?? process.env.NODE_ENV !== "test",
      },
    },
    { id: 1, username: "admin" },
    db,
  );
  const overviewSnapshot = overviewRes.ok ? overviewRes.content : "全站概览暂不可用";

  const isDailyBriefing = triggers.some((t) => t.kind === "daily_briefing");
  const title = isDailyBriefing
    ? `Muse 早安简报 · ${clock.todayKey}`
    : triggers.length > 0
      ? `Muse 主动巡检提醒 · ${clock.todayKey}`
      : `Muse 即时巡检简报 · ${clock.todayKey}`;

  const fallbackLines: string[] = [];
  if (triggers.length > 0) {
    fallbackLines.push("### 触发事项");
    for (const trig of triggers) {
      fallbackLines.push(`- **${trig.summary}**`);
      for (const item of trig.items.slice(0, 5)) {
        fallbackLines.push(`  - ${item}`);
      }
    }
  } else {
    fallbackLines.push("- 当前无逾期任务与预算超支项，站长手动触发巡检简报。");
  }
  fallbackLines.push(
    "",
    "### 当月收支快照",
    `- ${clock.monthKey} 收入 ¥${ledgerSummary.income.toFixed(2)} · 支出 ¥${ledgerSummary.expense.toFixed(2)} · 结余 ¥${ledgerSummary.balance.toFixed(2)}`,
    "",
    "### 全站状态摘录",
    overviewSnapshot.slice(0, 800),
  );
  const fallbackBody = fallbackLines.join("\n").trim();

  let finalBody = fallbackBody;
  const runtime = await loadAssistantRuntimeConfig(db);
  if (runtime.apiKey) {
    try {
      const llmText = await callAnthropicMessagesText({
        baseUrl: runtime.baseUrl,
        apiKey: runtime.apiKey,
        model: runtime.model,
        system: [
          formatSoulPrompt(soul),
          "请根据以下巡检触发项与全站快照，为站长合成一份精炼、克制、可直接阅读的《Muse 私人助理主动简报》（Markdown 列表，控制在 320 字以内，先给最重要待办/风险，再给可执行建议）。",
        ].join("\n\n"),
        userText: fallbackBody,
        maxTokens: 900,
        fetchImpl: options?.fetchImpl,
      });
      if (llmText.trim()) {
        finalBody = llmText.trim().slice(0, 3500);
      }
    } catch {
      finalBody = fallbackBody;
    }
  }

  const fields = [
    {
      label: "巡检模式",
      value: isDailyBriefing ? "每日早报" : force && triggers.length === 0 ? "手动简报" : "主动预警",
    },
    {
      label: "命中项数",
      value: `${triggers.length} 项`,
    },
    {
      label: "当月支出",
      value: `¥${ledgerSummary.expense.toFixed(2)}`,
    },
  ];

  const notifyResult = await createNotificationsService(db).notify({
    eventKey: "manual",
    level: "info",
    title,
    body: finalBody,
    channels: [...CHANNEL_TYPES],
    force: true,
    fields,
  });

  if (isDailyBriefing) {
    await writeSiteConfigValue(
      MUSE_LAST_BRIEFING_CONFIG_KEY,
      clock.todayKey,
      "Muse 每日早报最近一次发送日期（东八区 YYYY-MM-DD）",
      db,
    );
  }

  return {
    ok: true,
    triggers,
    title,
    body: finalBody,
    notified: notifyResult.sent,
  };
}

/* ------------------------------------------------------------------ */
/* 5. Sentinel 外链审批 (agent_approval)                               */
/* ------------------------------------------------------------------ */

function hashApprovalToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function toApprovalView(
  row: typeof agentApproval.$inferSelect,
  now = Date.now(),
): MuseApprovalView {
  const parsedArgs = safeJsonParse(row.argsJson);
  const args = asRecord(parsedArgs);
  let status: MuseApprovalView["status"] = "pending";
  if (row.status === "approved" || row.status === "rejected" || row.status === "expired") {
    status = row.status;
  } else if (row.expiresAt <= now) {
    status = "expired";
  }

  return {
    id: row.id,
    tool: row.tool,
    title: row.title,
    summary: row.summary,
    args,
    status,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt ?? null,
  };
}

export async function createSentinelApproval(
  input: {
    tool: string;
    title: string;
    summary: string;
    args?: Record<string, unknown>;
    ttlMs?: number;
  },
  db: AppDatabase = getDb(),
): Promise<SentinelApprovalCreated> {
  await ensureMuseTables();

  const id = `appr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const rawToken = crypto.randomBytes(24).toString("base64url");
  const tokenHash = hashApprovalToken(rawToken);
  const now = Date.now();
  const ttlMs =
    typeof input.ttlMs === "number" && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? Math.round(input.ttlMs)
      : DEFAULT_APPROVAL_TTL_MS;
  const expiresAt = now + ttlMs;

  const tool = (input.tool || "").trim().slice(0, 80) || "custom_action";
  const title = (input.title || "").trim().slice(0, 160) || "待审批操作";
  const summary = (input.summary || "").trim().slice(0, 600) || title;
  const argsObj = asRecord(input.args);

  const rowValues = {
    id,
    tool,
    title,
    summary,
    argsJson: JSON.stringify(argsObj),
    status: "pending",
    tokenHash,
    expiresAt,
    createdAt: now,
    resolvedAt: null,
  };

  await db.insert(agentApproval).values(rowValues);

  const origin = (env.SITE_URL || env.FRONTEND_ORIGIN || "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
  const baseQuery = `id=${encodeURIComponent(id)}&token=${encodeURIComponent(rawToken)}`;

  return {
    approval: toApprovalView(rowValues, now),
    rawToken,
    approveUrl: `${origin}/api/internal/approve?${baseQuery}&decision=approved`,
    rejectUrl: `${origin}/api/internal/approve?${baseQuery}&decision=rejected`,
  };
}

export async function resolveSentinelApproval(
  input: {
    id: string;
    token: string;
    decision: "approved" | "rejected";
  },
  db: AppDatabase = getDb(),
): Promise<SentinelApprovalResolution> {
  await ensureMuseTables();

  const cleanId = (input.id || "").trim();
  const cleanToken = (input.token || "").trim();
  if (!cleanId || !cleanToken) {
    return {
      ok: false,
      status: "invalid_token",
      message: "缺少审批单号或一次性安全凭证",
      approval: null,
    };
  }
  if (input.decision !== "approved" && input.decision !== "rejected") {
    return {
      ok: false,
      status: "invalid_token",
      message: "无效的审批决策参数",
      approval: null,
    };
  }

  const [row] = await db
    .select()
    .from(agentApproval)
    .where(eq(agentApproval.id, cleanId))
    .limit(1);

  if (!row) {
    return {
      ok: false,
      status: "not_found",
      message: "审批单不存在或已被清理",
      approval: null,
    };
  }

  const presentedHash = Buffer.from(hashApprovalToken(cleanToken), "utf8");
  const expectedHash = Buffer.from(row.tokenHash, "utf8");
  if (
    presentedHash.length !== expectedHash.length ||
    !crypto.timingSafeEqual(presentedHash, expectedHash)
  ) {
    return {
      ok: false,
      status: "invalid_token",
      message: "审批安全凭证校验失败",
      approval: null,
    };
  }

  const now = Date.now();
  if (row.status !== "pending" || row.resolvedAt !== null) {
    return {
      ok: false,
      status: "already_resolved",
      message: `该审批单已处理过（状态：${row.status === "approved" ? "已批准" : row.status === "rejected" ? "已驳回" : row.status}），一次性链接不可重复使用`,
      approval: toApprovalView(row, now),
    };
  }

  if (row.expiresAt <= now) {
    await db
      .update(agentApproval)
      .set({ status: "expired", resolvedAt: now })
      .where(eq(agentApproval.id, row.id));
    return {
      ok: false,
      status: "expired",
      message: "该审批链接已超过有效期",
      approval: toApprovalView({ ...row, status: "expired", resolvedAt: now }, now),
    };
  }

  await db
    .update(agentApproval)
    .set({
      status: input.decision,
      resolvedAt: now,
    })
    .where(eq(agentApproval.id, row.id));

  const updated = toApprovalView(
    {
      ...row,
      status: input.decision,
      resolvedAt: now,
    },
    now,
  );

  return {
    ok: true,
    status: input.decision,
    message:
      input.decision === "approved"
        ? `已批准操作「${row.title}」`
        : `已驳回操作「${row.title}」`,
    approval: updated,
  };
}

export async function listApprovals(
  limit = 20,
  db: AppDatabase = getDb(),
): Promise<MuseApprovalView[]> {
  await ensureMuseTables();
  const bounded = Math.min(100, Math.max(1, Math.round(limit)));
  const rows = await db
    .select()
    .from(agentApproval)
    .orderBy(desc(agentApproval.createdAt))
    .limit(bounded);
  const now = Date.now();
  return rows.map((row) => toApprovalView(row, now));
}

/* ------------------------------------------------------------------ */
/* 6. 统一管理接口处理器 handleMuseAdminAction                         */
/* ------------------------------------------------------------------ */

function toSkillCandidateView(row: typeof assistantSkill.$inferSelect): CloudSkill {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji || "🧬",
    when: row.whenText ?? "",
    steps: row.stepsText ?? "",
    ...(row.builtin ? { builtin: true } : {}),
    enabled: Boolean(row.enabled),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toStrategicMemoryView(row: typeof assistantMemory.$inferSelect): CloudMemory {
  const parsed = safeJsonParse(row.tagsJson);
  const tags = Array.isArray(parsed)
    ? parsed.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : [];
  return {
    id: row.id,
    text: row.text,
    tags,
    source: row.source === "user" ? "user" : "auto",
    hits: row.hits ?? 0,
    ...(row.lastUsedAt != null ? { lastUsedAt: row.lastUsedAt } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function handleMuseAdminAction(
  method: string,
  body: Record<string, unknown>,
  admin: { id: number; username: string },
  db: AppDatabase = getDb(),
): Promise<MuseAdminDashboard | Record<string, unknown>> {
  if (!admin || !admin.id) {
    throw errors.unauthorized("仅限站长本人操作 Muse 内核");
  }

  await ensureMuseTables();
  await ensureAssistantCloudTables();

  const upperMethod = (method || "GET").toUpperCase();

  if (upperMethod === "GET") {
    const [soul, trajectories, candidateRows, strategicRows, approvals] =
      await Promise.all([
        getSoul(db),
        listTrajectories(20, db),
        db
          .select()
          .from(assistantSkill)
          .where(
            and(
              isNull(assistantSkill.deletedAt),
              eq(assistantSkill.builtin, false),
              eq(assistantSkill.enabled, false),
            ),
          )
          .orderBy(desc(assistantSkill.updatedAt)),
        db
          .select()
          .from(assistantMemory)
          .where(
            and(
              isNull(assistantMemory.deletedAt),
              like(assistantMemory.tagsJson, "%策略经验%"),
            ),
          )
          .orderBy(desc(assistantMemory.updatedAt))
          .limit(30),
        listApprovals(20, db),
      ]);

    return {
      soul,
      trajectories,
      candidateSkills: candidateRows.map(toSkillCandidateView),
      strategicMemories: strategicRows.map(toStrategicMemoryView),
      approvals,
    };
  }

  if (upperMethod !== "POST") {
    throw errors.badRequest(`不支持的请求方法：${upperMethod}`);
  }

  const payload = asRecord(body);
  const action = typeof payload.action === "string" ? payload.action.trim() : "";

  switch (action) {
    case "update_soul": {
      const patch = asRecord(payload.soul ?? payload.patch ?? payload);
      const soul = await updateSoul(patch, db);
      return { ok: true, soul };
    }

    case "record_trajectory": {
      const toolsRaw = Array.isArray(payload.tools)
        ? payload.tools.filter((t): t is string => typeof t === "string")
        : [];
      const trajectory = await recordTrajectory(
        {
          id: typeof payload.id === "string" ? payload.id : undefined,
          conversationId:
            typeof payload.conversationId === "string" ? payload.conversationId : "",
          userPrompt:
            typeof payload.userPrompt === "string" ? payload.userPrompt : "",
          tools: toolsRaw,
          assistantExcerpt:
            typeof payload.assistantExcerpt === "string"
              ? payload.assistantExcerpt
              : "",
        },
        db,
      );
      return { ok: true, trajectory };
    }

    case "feedback": {
      const id = typeof payload.id === "string" ? payload.id : "";
      const conversationId =
        typeof payload.conversationId === "string" ? payload.conversationId : "";
      const feedback = normalizeFeedback(payload.feedback);
      const trajectory = await rateTrajectory(
        id || conversationId,
        feedback,
        db,
        conversationId,
      );
      return { ok: true, trajectory };
    }

    case "reflect_now": {
      const result = await runMuseReflection(undefined, db);
      return { ...result };
    }

    case "heartbeat_now": {
      const result = await runMuseHeartbeat({ force: true }, db);
      return { ...result };
    }

    case "approve_skill": {
      const skillId = String(payload.id ?? payload.skillId ?? "").trim();
      if (!skillId) throw errors.badRequest("缺少候选技能 id");
      const [existing] = await db
        .select()
        .from(assistantSkill)
        .where(eq(assistantSkill.id, skillId))
        .limit(1);
      if (!existing || existing.deletedAt !== null) {
        throw errors.notFound("候选技能不存在或已删除");
      }
      const now = Date.now();
      await db
        .update(assistantSkill)
        .set({ enabled: true, updatedAt: now, deletedAt: null })
        .where(eq(assistantSkill.id, skillId));

      const updatedSkill = toSkillCandidateView({
        ...existing,
        enabled: true,
        updatedAt: now,
        deletedAt: null,
      });
      return { ok: true, skill: updatedSkill };
    }

    case "reject_skill": {
      const skillId = String(payload.id ?? payload.skillId ?? "").trim();
      if (!skillId) throw errors.badRequest("缺少候选技能 id");
      const now = Date.now();
      await db
        .update(assistantSkill)
        .set({ enabled: false, deletedAt: now, updatedAt: now })
        .where(eq(assistantSkill.id, skillId));
      return { ok: true, id: skillId, deletedAt: now };
    }

    case "resolve_approval": {
      const id = String(payload.id ?? "").trim();
      const decision = payload.decision === "approved" ? "approved" : "rejected";
      if (!id) throw errors.badRequest("缺少审批单 id");

      if (typeof payload.token === "string" && payload.token.trim()) {
        const res = await resolveSentinelApproval(
          { id, token: payload.token.trim(), decision },
          db,
        );
        return { ...res };
      }

      // 站长已通过会话强鉴权进入后台面板，可直接裁决 pending 状态审批单
      const [row] = await db
        .select()
        .from(agentApproval)
        .where(eq(agentApproval.id, id))
        .limit(1);
      if (!row) throw errors.notFound("审批单不存在");

      const now = Date.now();
      if (row.status !== "pending" || row.resolvedAt !== null) {
        return {
          ok: false,
          status: "already_resolved",
          message: "该审批单已处理过",
          approval: toApprovalView(row, now),
        };
      }
      if (row.expiresAt <= now) {
        await db
          .update(agentApproval)
          .set({ status: "expired", resolvedAt: now })
          .where(eq(agentApproval.id, id));
        return {
          ok: false,
          status: "expired",
          message: "该审批单已过期",
          approval: toApprovalView({ ...row, status: "expired", resolvedAt: now }, now),
        };
      }

      await db
        .update(agentApproval)
        .set({ status: decision, resolvedAt: now })
        .where(eq(agentApproval.id, id));
      return {
        ok: true,
        status: decision,
        message: decision === "approved" ? "已批准" : "已驳回",
        approval: toApprovalView({ ...row, status: decision, resolvedAt: now }, now),
      };
    }

    default:
      throw errors.badRequest(`未知的 Muse 操作：${action || "(empty)"}`);
  }
}

export async function handleMuseProxyRequest(
  request: Request,
  admin: { id: number; username?: string },
  db: AppDatabase = getDb(),
): Promise<Response> {
  const noStore = { "cache-control": "private, no-store" };
  let body: Record<string, unknown> = {};
  if (request.method === "POST") {
    try {
      const parsed: unknown = await request.json();
      body = asRecord(parsed);
    } catch {
      return NextResponse.json(
        { error: { message: "请求体不是合法 JSON", code: "bad_json" } },
        { status: 400, headers: noStore },
      );
    }
  }
  const result = await handleMuseAdminAction(
    request.method,
    body,
    { id: admin.id, username: admin.username ?? "admin" },
    db,
  );
  return NextResponse.json(result, { status: 200, headers: noStore });
}
