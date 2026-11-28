import { revalidatePosts } from "@/lib/revalidate";
import { getLibsqlClient, isTursoConfigured } from "@/server/db/client";
import { readJson } from "@/server/http/body";
import { errors } from "@/server/http/errors";
import { handle } from "@/server/http/handler";
import { requireCronSecret } from "@/server/http/internal-auth";
import {
  ensureMuseTables,
  resolveSentinelApproval,
  runMuseHeartbeat,
  runMuseReflection,
  type MuseHeartbeatResult,
  type MuseReflectionResult,
} from "@/server/modules/assistant/muse";
import { getFeedService } from "@/server/modules/feed";
import { getNotificationsService } from "@/server/modules/notifications";
import { internalNotifyInput } from "@/server/modules/notifications/contracts";
import { runChecksNow } from "@/server/modules/notifications/scheduler";
import { describeError } from "@/server/modules/notifications/transport";
import { getPodcastService } from "@/server/modules/podcast";
import { getPostsService } from "@/server/modules/posts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ action: string }>;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderApprovalHtml(params: {
  ok: boolean;
  heading: string;
  message: string;
  detail?: string;
}): string {
  const accent = params.ok ? "#0284c7" : "#dc2626";
  const badgeBg = params.ok ? "#e0f2fe" : "#fee2e2";
  const badgeText = params.ok ? "已完成" : "未生效";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(params.heading)} · Muse Sentinel</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
    .card { width: 100%; max-width: 420px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 18px; padding: 26px 24px; box-shadow: 0 12px 32px -12px rgba(15, 23, 42, 0.12); }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; background: ${badgeBg}; color: ${accent}; font-size: 12px; font-weight: 600; }
    h1 { margin: 12px 0 8px; font-size: 19px; line-height: 1.4; }
    p { margin: 0; font-size: 14px; line-height: 1.65; color: #475569; }
    .detail { margin-top: 14px; padding: 10px 12px; border-radius: 10px; background: #f1f5f9; font-size: 12.5px; color: #64748b; }
    .foot { margin-top: 18px; font-size: 12px; color: #94a3b8; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">${badgeText}</span>
    <h1>${escapeHtml(params.heading)}</h1>
    <p>${escapeHtml(params.message)}</p>
    ${params.detail ? `<div class="detail">${escapeHtml(params.detail)}</div>` : ""}
    <div class="foot">Muse Sentinel 外链安全审批 · 可直接关闭此页面</div>
  </main>
</body>
</html>`;
}

function isShanghaiMidnightReflectionWindow(now: Date = new Date()): boolean {
  const shifted = new Date(now.getTime() + 8 * 3600_000);
  return shifted.getUTCHours() === 0 && shifted.getUTCMinutes() < 15;
}

/**
 * 统一内部运维与边缘调度中枢（严守 Vercel Hobby 函数数量上限）：
 * - POST /api/internal/notify  : 外部探针/CI 推送通知（保持原契约 100% 兼容）
 * - POST|GET /api/internal/cron: 由前置 Cloudflare Worker Cron Triggers 定时唤醒，
 *   统一执行文章排期发布、行情快照采样与涨跌预警、运维健康巡检，以及按需刷新 RSS / 播客源。
 */
let tursoIndexesEnsured = false;

async function ensureTursoIndexes(): Promise<void> {
  if (tursoIndexesEnsured || !isTursoConfigured()) return;
  const client = getLibsqlClient();
  await client.batch(
    [
      'CREATE INDEX IF NOT EXISTS "idx_post_list_order" ON "post" ("status", "is_pinned", "created_at", "id")',
      'CREATE INDEX IF NOT EXISTS "idx_post_status_scheduled_at" ON "post" ("status", "scheduled_at")',
      'CREATE INDEX IF NOT EXISTS "idx_photo_album_sort" ON "photo" ("album_id", "sort", "id")',
      {
        sql: 'INSERT OR IGNORE INTO "__migrations" ("filename", "applied_at") VALUES (?, ?)',
        args: ["0029_perf_indexes.sql", Date.now()],
      },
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
      'CREATE INDEX IF NOT EXISTS "idx_assistant_conv_updated" ON "assistant_conversation" ("updated_at")',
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
      'CREATE INDEX IF NOT EXISTS "idx_assistant_mem_updated" ON "assistant_memory" ("updated_at")',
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
      'CREATE INDEX IF NOT EXISTS "idx_assistant_task_updated" ON "assistant_task" ("updated_at")',
      'CREATE INDEX IF NOT EXISTS "idx_assistant_task_status_due" ON "assistant_task" ("status", "due_at")',
      `CREATE TABLE IF NOT EXISTS "assistant_note" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "title" TEXT NOT NULL DEFAULT '',
        "text" TEXT NOT NULL,
        "created_at" INTEGER NOT NULL,
        "updated_at" INTEGER NOT NULL,
        "deleted_at" INTEGER
      )`,
      'CREATE INDEX IF NOT EXISTS "idx_assistant_note_updated" ON "assistant_note" ("updated_at")',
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
      'CREATE INDEX IF NOT EXISTS "idx_assistant_skill_updated" ON "assistant_skill" ("updated_at")',
      {
        sql: 'INSERT OR IGNORE INTO "__migrations" ("filename", "applied_at") VALUES (?, ?)',
        args: ["0030_assistant_cloud.sql", Date.now()],
      },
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
      'CREATE INDEX IF NOT EXISTS "idx_life_report_kind_period" ON "life_report" ("kind", "period_key")',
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
      'CREATE INDEX IF NOT EXISTS "idx_investment_memo_watch" ON "investment_memo" ("watch_id", "occurred_at")',
      {
        sql: 'INSERT OR IGNORE INTO "__migrations" ("filename", "applied_at") VALUES (?, ?)',
        args: ["0031_phase2_muse_and_reports.sql", Date.now()],
      },
    ],
    "write",
  );
  tursoIndexesEnsured = true;
}

async function runCronTick(request: Request) {
  requireCronSecret(request);
  const url = new URL(request.url);
  const includeFeeds =
    url.searchParams.get("feeds") === "1" ||
    new Date().getUTCMinutes() < 15;

  const errorsList: string[] = [];

  try {
    await ensureTursoIndexes();
    await ensureMuseTables();
  } catch (error) {
    errorsList.push(`db.indexes: ${describeError(error)}`);
  }

  let scheduledPostsChanged = 0;

  try {
    scheduledPostsChanged = await getPostsService().runDuePostSchedules();
    if (scheduledPostsChanged > 0) {
      revalidatePosts();
    }
  } catch (error) {
    errorsList.push(`posts.schedule: ${describeError(error)}`);
  }

  let checkReport: Awaited<ReturnType<typeof runChecksNow>> | null = null;
  try {
    checkReport = await runChecksNow();
    if (checkReport.errors.length > 0) {
      errorsList.push(...checkReport.errors);
    }
  } catch (error) {
    errorsList.push(`notifications.checks: ${describeError(error)}`);
  }

  let feedResult: { fetched: number; inserted: number; failed: number } | null =
    null;
  let podcastResult: { shows: number; inserted: number } | null = null;

  if (includeFeeds) {
    const [feedSettled, podcastSettled] = await Promise.allSettled([
      getFeedService().refresh(),
      getPodcastService().refreshAll(),
    ]);
    if (feedSettled.status === "fulfilled") {
      feedResult = feedSettled.value;
    } else {
      errorsList.push(`feed.refresh: ${describeError(feedSettled.reason)}`);
    }
    if (podcastSettled.status === "fulfilled") {
      podcastResult = podcastSettled.value;
    } else {
      errorsList.push(
        `podcast.refresh: ${describeError(podcastSettled.reason)}`,
      );
    }
  }

  let museHeartbeat: MuseHeartbeatResult | null = null;
  try {
    museHeartbeat = await runMuseHeartbeat({ force: false });
  } catch (error) {
    errorsList.push(`muse.heartbeat: ${describeError(error)}`);
  }

  let museReflection: MuseReflectionResult | null = null;
  if (isShanghaiMidnightReflectionWindow()) {
    try {
      museReflection = await runMuseReflection();
    } catch (error) {
      errorsList.push(`muse.reflect: ${describeError(error)}`);
    }
  }

  return {
    ok: true,
    ran_at: new Date().toISOString(),
    posts_changed: scheduledPostsChanged,
    triggered: checkReport?.triggered ?? [],
    feeds_refreshed: includeFeeds,
    feed: feedResult,
    podcast: podcastResult,
    muse_heartbeat: museHeartbeat,
    muse_reflection: museReflection,
    errors: errorsList,
  };
}

async function runApproveEndpoint(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const id = (url.searchParams.get("id") ?? "").trim();
  const token = (url.searchParams.get("token") ?? "").trim();
  const decisionRaw = (url.searchParams.get("decision") ?? "").trim();

  if (decisionRaw !== "approved" && decisionRaw !== "rejected") {
    return new Response(
      renderApprovalHtml({
        ok: false,
        heading: "审批请求参数无效",
        message: "缺少有效的审批动作（decision 必须为 approved 或 rejected）。",
      }),
      {
        status: 400,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "private, no-store",
        },
      },
    );
  }

  const res = await resolveSentinelApproval({
    id,
    token,
    decision: decisionRaw,
  });

  const heading = res.ok
    ? res.status === "approved"
      ? "已批准执行"
      : "已驳回操作"
    : "审批链接未生效";

  return new Response(
    renderApprovalHtml({
      ok: res.ok,
      heading,
      message: res.message,
      detail: res.approval
        ? `${res.approval.title} · ${res.approval.summary}`
        : undefined,
    }),
    {
      status: res.ok ? 200 : 400,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "private, no-store",
      },
    },
  );
}

export async function GET(request: Request, context: RouteContext) {
  return handle(
    async () => {
      const { action } = await context.params;
      if (action === "cron") {
        return runCronTick(request);
      }
      if (action === "heartbeat") {
        requireCronSecret(request);
        const url = new URL(request.url);
        return runMuseHeartbeat({
          force: url.searchParams.get("force") === "1",
        });
      }
      if (action === "reflect") {
        requireCronSecret(request);
        return runMuseReflection();
      }
      if (action === "approve") {
        return runApproveEndpoint(request);
      }
      throw errors.notFound();
    },
    { request },
  );
}

export async function POST(request: Request, context: RouteContext) {
  return handle(
    async () => {
      const { action } = await context.params;
      if (action === "notify") {
        requireCronSecret(request);
        const input = internalNotifyInput.parse(await readJson(request));
        return getNotificationsService().notify(input, { recordSkip: true });
      }
      if (action === "cron") {
        return runCronTick(request);
      }
      if (action === "heartbeat") {
        requireCronSecret(request);
        const url = new URL(request.url);
        return runMuseHeartbeat({
          force: url.searchParams.get("force") === "1",
        });
      }
      if (action === "reflect") {
        requireCronSecret(request);
        return runMuseReflection();
      }
      throw errors.notFound();
    },
    { request },
  );
}
