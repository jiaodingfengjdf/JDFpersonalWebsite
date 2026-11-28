import type { InStatement } from "@libsql/client/http";
import { and, desc, eq, gte, lt } from "drizzle-orm";
import { getDb, getLibsqlClient, isTursoConfigured } from "@/server/db/client";
import type { AppDatabase } from "@/server/db/types";
import {
  chatter,
  collectionItem,
  gameItem,
  ledgerCategory,
  ledgerTxn,
  libraryBook,
  lifeReport,
  marketWatch,
  post,
  watchItem,
} from "@/server/db/schema";
import { errors } from "@/server/http/errors";
import {
  loadAssistantRuntimeConfig,
  type AssistantRuntimeConfig,
} from "@/server/modules/assistant/service";
import { getNotificationsService } from "@/server/modules/notifications";
import { createNotificationsService } from "@/server/modules/notifications/service";
import type { NotifyResult } from "@/server/modules/notifications/contracts";

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const PHASE2_DDL_STATEMENTS: string[] = [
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

let phase2Ensured = false;
let phase2Ensuring: Promise<void> | null = null;

export async function ensurePhase2TablesOnTurso(): Promise<void> {
  if (phase2Ensured || !isTursoConfigured()) return;
  if (phase2Ensuring) return phase2Ensuring;

  phase2Ensuring = (async () => {
    const client = getLibsqlClient();
    const statements: InStatement[] = [...PHASE2_DDL_STATEMENTS];
    await client.batch(statements, "write");
    phase2Ensured = true;
  })().finally(() => {
    phase2Ensuring = null;
  });

  return phase2Ensuring;
}

export type ReportKind = "weekly" | "annual";

export interface PeriodBounds {
  periodKey: string;
  kind: ReportKind;
  title: string;
  rangeLabel: string;
  startMs: number;
  endMs: number;
}

export interface PublicLedgerMetrics {
  txCount: number;
  savingsRatePct: number | null;
  expenseStructure: Array<{
    category: string;
    sharePct: number;
  }>;
}

export interface PrivateLedgerBreakdown {
  periodKey: string;
  income: number;
  expense: number;
  net: number;
  txCount: number;
  savingsRatePct: number | null;
  byCategory: Array<{
    category: string;
    amount: number;
    sharePct: number;
  }>;
}

export interface PublicReportMetrics {
  posts: {
    publishedCount: number;
    totalWords: number;
    highlights: Array<{
      title: string;
      slug: string;
      wordCount: number;
      views: number;
    }>;
  };
  chatters: {
    count: number;
  };
  library: {
    readingCount: number;
    finishedCount: number;
    highlights: Array<{
      title: string;
      author: string;
      status: string;
      rating: number;
    }>;
  };
  watch: {
    watchingCount: number;
    watchedCount: number;
    highlights: Array<{
      title: string;
      kind: string;
      status: string;
      rating: number;
      progress: string;
    }>;
  };
  games: {
    playingCount: number;
    finishedCount: number;
    totalHours: number;
    highlights: Array<{
      title: string;
      platform: string;
      status: string;
      hours: number;
      rating: number;
    }>;
  };
  collections: {
    addedCount: number;
    byKind: Array<{ kind: string; count: number }>;
  };
  market: {
    trackedCount: number;
    cnCount: number;
    usCount: number;
    fundCount: number;
  };
  ledger: PublicLedgerMetrics;
}

export interface LifeReportView {
  id: number | null;
  periodKey: string;
  kind: ReportKind;
  title: string;
  rangeLabel: string;
  startMs: number;
  endMs: number;
  metrics: PublicReportMetrics;
  narrative: string;
  isPublic: boolean;
  archived: boolean;
  updatedAt: string | null;
}

export interface ReportsPublicBundle {
  generatedAt: string;
  currentWeek: LifeReportView;
  currentYear: LifeReportView;
  archive: LifeReportView[];
}

export interface GenerateReportInput {
  periodKey: string;
  kind?: ReportKind;
  pushFeishu?: boolean;
}

export interface GenerateReportResult {
  report: LifeReportView;
  aiSource: "deepseek" | "template";
  pushed: boolean;
  pushResult?: NotifyResult;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatMonthDayShanghai(utcMs: number): string {
  const shifted = new Date(utcMs + SHANGHAI_OFFSET_MS);
  return `${pad2(shifted.getUTCMonth() + 1)}.${pad2(shifted.getUTCDate())}`;
}

export function formatIsoWeekKey(input: Date | number = Date.now()): string {
  const utcMs = typeof input === "number" ? input : input.getTime();
  const shifted = new Date(utcMs + SHANGHAI_OFFSET_MS);
  const d = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()),
  );
  const dayNum = (d.getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  d.setUTCDate(d.getUTCDate() - dayNum + 3); // Thursday of ISO week
  const isoYear = d.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const firstDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNum + 3);
  const weekNo = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * DAY_MS));
  return `${isoYear}-W${pad2(weekNo)}`;
}

export function formatYearKey(input: Date | number = Date.now()): string {
  const utcMs = typeof input === "number" ? input : input.getTime();
  const shifted = new Date(utcMs + SHANGHAI_OFFSET_MS);
  return String(shifted.getUTCFullYear());
}

export function resolvePeriodBounds(
  rawPeriodKey: string,
  kindHint?: ReportKind,
): PeriodBounds {
  const key = rawPeriodKey.trim().toUpperCase();
  const weekMatch = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/.exec(key);
  if (weekMatch) {
    if (kindHint && kindHint !== "weekly") {
      throw errors.badRequest(`周期键 ${key} 与类型 ${kindHint} 不匹配`);
    }
    const isoYear = Number(weekMatch[1]);
    const week = Number(weekMatch[2]);
    const jan4 = Date.UTC(isoYear, 0, 4);
    const jan4Day = (new Date(jan4).getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
    const week1MondayShifted = jan4 - jan4Day * DAY_MS;
    const startShifted = week1MondayShifted + (week - 1) * 7 * DAY_MS;
    // Validate that this week actually belongs to isoYear (e.g. reject W53 on 52-week years)
    const thursdayYear = new Date(startShifted + 3 * DAY_MS).getUTCFullYear();
    if (thursdayYear !== isoYear) {
      throw errors.badRequest(`${isoYear} 年不存在第 ${week} 个 ISO 周`);
    }
    const startMs = startShifted - SHANGHAI_OFFSET_MS;
    const endMs = startMs + 7 * DAY_MS;
    const rangeLabel = `${formatMonthDayShanghai(startMs)} — ${formatMonthDayShanghai(endMs - 1)}`;
    return {
      periodKey: key,
      kind: "weekly",
      title: `${isoYear} 年第 ${pad2(week)} 周量化周报`,
      rangeLabel,
      startMs,
      endMs,
    };
  }

  const yearMatch = /^(\d{4})$/.exec(key);
  if (yearMatch) {
    if (kindHint && kindHint !== "annual") {
      throw errors.badRequest(`周期键 ${key} 与类型 ${kindHint} 不匹配`);
    }
    const year = Number(yearMatch[1]);
    if (year < 1970 || year > 2100) {
      throw errors.badRequest("年份超出有效范围");
    }
    const startMs = Date.UTC(year, 0, 1) - SHANGHAI_OFFSET_MS;
    const endMs = Date.UTC(year + 1, 0, 1) - SHANGHAI_OFFSET_MS;
    return {
      periodKey: key,
      kind: "annual",
      title: `${year} 年度量化回顾`,
      rangeLabel: `${year}.01.01 — ${year}.12.31`,
      startMs,
      endMs,
    };
  }

  throw errors.badRequest(
    "无效的周期格式，请使用 ISO 周（如 2026-W48）或四位年份（如 2026）",
  );
}

function emptyPublicMetrics(): PublicReportMetrics {
  return {
    posts: { publishedCount: 0, totalWords: 0, highlights: [] },
    chatters: { count: 0 },
    library: { readingCount: 0, finishedCount: 0, highlights: [] },
    watch: { watchingCount: 0, watchedCount: 0, highlights: [] },
    games: { playingCount: 0, finishedCount: 0, totalHours: 0, highlights: [] },
    collections: { addedCount: 0, byKind: [] },
    market: { trackedCount: 0, cnCount: 0, usCount: 0, fundCount: 0 },
    ledger: { txCount: 0, savingsRatePct: null, expenseStructure: [] },
  };
}

/**
 * 严格脱敏清洗器：确保从 DB 归档读取或对外输出的指标对象绝不携带任何具体金额字段。
 */
export function sanitizePublicMetrics(raw: unknown): PublicReportMetrics {
  const base = emptyPublicMetrics();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;

  const postsRaw = (obj.posts ?? {}) as Record<string, unknown>;
  const chattersRaw = (obj.chatters ?? {}) as Record<string, unknown>;
  const libraryRaw = (obj.library ?? {}) as Record<string, unknown>;
  const watchRaw = (obj.watch ?? {}) as Record<string, unknown>;
  const gamesRaw = (obj.games ?? {}) as Record<string, unknown>;
  const collectionsRaw = (obj.collections ?? {}) as Record<string, unknown>;
  const marketRaw = (obj.market ?? {}) as Record<string, unknown>;
  const ledgerRaw = (obj.ledger ?? {}) as Record<string, unknown>;

  const rawStructure = Array.isArray(ledgerRaw.expenseStructure)
    ? ledgerRaw.expenseStructure
    : [];

  return {
    posts: {
      publishedCount: Number(postsRaw.publishedCount) || 0,
      totalWords: Number(postsRaw.totalWords) || 0,
      highlights: Array.isArray(postsRaw.highlights)
        ? postsRaw.highlights.slice(0, 6).map((item) => {
            const rec = (item ?? {}) as Record<string, unknown>;
            return {
              title: String(rec.title ?? ""),
              slug: String(rec.slug ?? ""),
              wordCount: Number(rec.wordCount) || 0,
              views: Number(rec.views) || 0,
            };
          })
        : [],
    },
    chatters: {
      count: Number(chattersRaw.count) || 0,
    },
    library: {
      readingCount: Number(libraryRaw.readingCount) || 0,
      finishedCount: Number(libraryRaw.finishedCount) || 0,
      highlights: Array.isArray(libraryRaw.highlights)
        ? libraryRaw.highlights.slice(0, 6).map((item) => {
            const rec = (item ?? {}) as Record<string, unknown>;
            return {
              title: String(rec.title ?? ""),
              author: String(rec.author ?? ""),
              status: String(rec.status ?? ""),
              rating: Number(rec.rating) || 0,
            };
          })
        : [],
    },
    watch: {
      watchingCount: Number(watchRaw.watchingCount) || 0,
      watchedCount: Number(watchRaw.watchedCount) || 0,
      highlights: Array.isArray(watchRaw.highlights)
        ? watchRaw.highlights.slice(0, 6).map((item) => {
            const rec = (item ?? {}) as Record<string, unknown>;
            return {
              title: String(rec.title ?? ""),
              kind: String(rec.kind ?? ""),
              status: String(rec.status ?? ""),
              rating: Number(rec.rating) || 0,
              progress: String(rec.progress ?? ""),
            };
          })
        : [],
    },
    games: {
      playingCount: Number(gamesRaw.playingCount) || 0,
      finishedCount: Number(gamesRaw.finishedCount) || 0,
      totalHours: round1(Number(gamesRaw.totalHours) || 0),
      highlights: Array.isArray(gamesRaw.highlights)
        ? gamesRaw.highlights.slice(0, 6).map((item) => {
            const rec = (item ?? {}) as Record<string, unknown>;
            return {
              title: String(rec.title ?? ""),
              platform: String(rec.platform ?? ""),
              status: String(rec.status ?? ""),
              hours: round1(Number(rec.hours) || 0),
              rating: Number(rec.rating) || 0,
            };
          })
        : [],
    },
    collections: {
      addedCount: Number(collectionsRaw.addedCount) || 0,
      byKind: Array.isArray(collectionsRaw.byKind)
        ? collectionsRaw.byKind.map((item) => {
            const rec = (item ?? {}) as Record<string, unknown>;
            return {
              kind: String(rec.kind ?? "link"),
              count: Number(rec.count) || 0,
            };
          })
        : [],
    },
    market: {
      trackedCount: Number(marketRaw.trackedCount) || 0,
      cnCount: Number(marketRaw.cnCount) || 0,
      usCount: Number(marketRaw.usCount) || 0,
      fundCount: Number(marketRaw.fundCount) || 0,
    },
    ledger: {
      txCount: Number(ledgerRaw.txCount) || 0,
      savingsRatePct:
        typeof ledgerRaw.savingsRatePct === "number" &&
        Number.isFinite(ledgerRaw.savingsRatePct)
          ? round1(ledgerRaw.savingsRatePct)
          : null,
      // Explicitly pick ONLY category & sharePct — never amount/income/expense!
      expenseStructure: rawStructure
        .map((item) => {
          const rec = (item ?? {}) as Record<string, unknown>;
          return {
            category: String(rec.category ?? "未分类"),
            sharePct: round1(Number(rec.sharePct) || 0),
          };
        })
        .filter((entry) => entry.sharePct > 0),
    },
  };
}

function normalizeApiRoot(baseUrl: string, fallback: string): string {
  let root = (baseUrl || "").trim();
  if (!root) return fallback;
  if (!/^https?:\/\//i.test(root)) root = `https://${root}`;
  for (let i = 0; i < 6; i += 1) {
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

function buildTemplateNarrative(
  bounds: PeriodBounds,
  metrics: PublicReportMetrics,
): string {
  const scopeWord = bounds.kind === "annual" ? "本年度" : "本周";
  const parts: string[] = [];

  if (metrics.posts.publishedCount > 0 || metrics.chatters.count > 0) {
    parts.push(
      `${scopeWord}共完成 ${metrics.posts.publishedCount} 篇长文写作（累计 ${metrics.posts.totalWords.toLocaleString("zh-CN")} 字），记录了 ${metrics.chatters.count} 条日常片羽。持续而克制的文字输出，让思考在时间里留下了可回溯的锚点。`,
    );
  } else {
    parts.push(
      `${scopeWord}暂未发布新文章，创作处于沉淀与输入蓄力阶段。留白同样是节奏的一部分。`,
    );
  }

  const inputTouches =
    metrics.library.readingCount +
    metrics.library.finishedCount +
    metrics.watch.watchingCount +
    metrics.watch.watchedCount +
    metrics.games.playingCount +
    metrics.games.finishedCount +
    metrics.collections.addedCount;

  if (inputTouches > 0) {
    const bookSeg =
      metrics.library.readingCount + metrics.library.finishedCount > 0
        ? `书架在读 ${metrics.library.readingCount} 本、读完 ${metrics.library.finishedCount} 本`
        : "书架保持静默";
    const mediaSeg =
      metrics.watch.watchingCount + metrics.watch.watchedCount > 0
        ? `观影追剧在看 ${metrics.watch.watchingCount} 部、看完 ${metrics.watch.watchedCount} 部`
        : "";
    const gameSeg =
      metrics.games.playingCount + metrics.games.finishedCount > 0
        ? `游戏投入约 ${metrics.games.totalHours} 小时（通关 ${metrics.games.finishedCount} 部）`
        : "";
    const colSeg =
      metrics.collections.addedCount > 0
        ? `新增 ${metrics.collections.addedCount} 条灵感收藏`
        : "";
    const joined = [bookSeg, mediaSeg, gameSeg, colSeg].filter(Boolean).join("；");
    parts.push(`精神输入层面：${joined}。`);
  }

  const financeSegs: string[] = [];
  if (metrics.ledger.savingsRatePct !== null) {
    const topCat = metrics.ledger.expenseStructure[0];
    financeSegs.push(
      `${scopeWord}储蓄率为 ${metrics.ledger.savingsRatePct}%${
        topCat ? `，主要支出集中于「${topCat.category}」（占比 ${topCat.sharePct}%）` : ""
      }`,
    );
  }
  if (metrics.market.trackedCount > 0) {
    financeSegs.push(`投研观察池维持 ${metrics.market.trackedCount} 只核心标的跟踪`);
  }
  if (financeSegs.length > 0) {
    parts.push(`资产与秩序层面：${financeSegs.join("，")}。保持审慎与耐心，让复利在长期主义中自然生长。`);
  }

  return parts.join("\n\n");
}

function toMs(val: Date | number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.getTime();
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

export interface ReportsServiceDeps {
  fetchImpl?: typeof fetch;
  loadRuntimeConfig?: (db: AppDatabase) => Promise<AssistantRuntimeConfig>;
  notify?: (input: {
    eventKey: string;
    level: "info" | "warning" | "critical";
    title: string;
    body: string;
    channels?: Array<"telegram" | "email" | "webhook" | "feishu">;
    force: boolean;
    fields: Array<{ label: string; value: string }>;
  }) => Promise<NotifyResult>;
}

export function createReportsService(
  db: AppDatabase,
  deps: ReportsServiceDeps = {},
) {
  const fetchFn = deps.fetchImpl ?? globalThis.fetch;
  const loadConfig = deps.loadRuntimeConfig ?? loadAssistantRuntimeConfig;

  async function computeLedgerInternal(bounds: PeriodBounds): Promise<{
    publicLedger: PublicLedgerMetrics;
    privateLedger: PrivateLedgerBreakdown;
  }> {
    const rows = await db
      .select({
        kind: ledgerTxn.kind,
        amount: ledgerTxn.amount,
        categoryName: ledgerCategory.name,
      })
      .from(ledgerTxn)
      .leftJoin(ledgerCategory, eq(ledgerCategory.id, ledgerTxn.categoryId))
      .where(
        and(
          gte(ledgerTxn.occurredAt, bounds.startMs),
          lt(ledgerTxn.occurredAt, bounds.endMs),
        ),
      );

    let income = 0;
    let expense = 0;
    const categoryTotals = new Map<string, number>();

    for (const row of rows) {
      const amt = Number(row.amount) || 0;
      if (row.kind === "income") {
        income += amt;
      } else if (row.kind === "expense") {
        expense += amt;
        const cat = (row.categoryName ?? "").trim() || "未分类";
        categoryTotals.set(cat, (categoryTotals.get(cat) ?? 0) + amt);
      }
    }

    income = round2(income);
    expense = round2(expense);
    const net = round2(income - expense);
    const savingsRatePct =
      income > 0 ? round1(((income - expense) / income) * 100) : null;

    const byCategory = [...categoryTotals.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([category, amount]) => ({
        category,
        amount: round2(amount),
        sharePct: expense > 0 ? round1((amount / expense) * 100) : 0,
      }));

    return {
      publicLedger: {
        txCount: rows.length,
        savingsRatePct,
        expenseStructure: byCategory.map(({ category, sharePct }) => ({
          category,
          sharePct,
        })),
      },
      privateLedger: {
        periodKey: bounds.periodKey,
        income,
        expense,
        net,
        txCount: rows.length,
        savingsRatePct,
        byCategory,
      },
    };
  }

  async function computePeriodMetrics(
    periodKey: string,
    kindHint?: ReportKind,
  ): Promise<{
    bounds: PeriodBounds;
    publicMetrics: PublicReportMetrics;
    privateLedger: PrivateLedgerBreakdown;
  }> {
    await ensurePhase2TablesOnTurso();
    const bounds = resolvePeriodBounds(periodKey, kindHint);
    const startDate = new Date(bounds.startMs);
    const endDate = new Date(bounds.endMs);

    const [
      publishedPosts,
      chattersInPeriod,
      books,
      watches,
      games,
      collectionsInPeriod,
      watchesMarket,
      ledgerData,
    ] = await Promise.all([
      db
        .select({
          title: post.title,
          slug: post.slug,
          wordCount: post.wordCount,
          content: post.content,
          views: post.views,
          publishedAt: post.publishedAt,
          createdAt: post.createdAt,
        })
        .from(post)
        .where(eq(post.status, "published")),
      db
        .select({ id: chatter.id })
        .from(chatter)
        .where(
          and(
            eq(chatter.status, "published"),
            gte(chatter.createdAt, startDate),
            lt(chatter.createdAt, endDate),
          ),
        ),
      db
        .select({
          title: libraryBook.title,
          author: libraryBook.author,
          status: libraryBook.status,
          rating: libraryBook.rating,
          updatedAt: libraryBook.updatedAt,
        })
        .from(libraryBook)
        .where(
          and(
            gte(libraryBook.updatedAt, startDate),
            lt(libraryBook.updatedAt, endDate),
          ),
        )
        .orderBy(desc(libraryBook.updatedAt)),
      db
        .select({
          title: watchItem.title,
          kind: watchItem.kind,
          status: watchItem.status,
          rating: watchItem.rating,
          progress: watchItem.progress,
          updatedAt: watchItem.updatedAt,
        })
        .from(watchItem)
        .where(
          and(
            gte(watchItem.updatedAt, startDate),
            lt(watchItem.updatedAt, endDate),
          ),
        )
        .orderBy(desc(watchItem.updatedAt)),
      db
        .select({
          title: gameItem.title,
          platform: gameItem.platform,
          status: gameItem.status,
          hours: gameItem.hours,
          rating: gameItem.rating,
          startedAt: gameItem.startedAt,
          finishedAt: gameItem.finishedAt,
          updatedAt: gameItem.updatedAt,
        })
        .from(gameItem)
        .orderBy(desc(gameItem.updatedAt)),
      db
        .select({
          kind: collectionItem.kind,
        })
        .from(collectionItem)
        .where(
          and(
            eq(collectionItem.isPublic, 1),
            gte(collectionItem.createdAt, startDate),
            lt(collectionItem.createdAt, endDate),
          ),
        ),
      db
        .select({
          kind: marketWatch.kind,
          market: marketWatch.market,
          createdAt: marketWatch.createdAt,
        })
        .from(marketWatch),
      computeLedgerInternal(bounds),
    ]);

    const periodPosts = publishedPosts
      .filter((row) => {
        const ts = toMs(row.publishedAt) ?? toMs(row.createdAt);
        return ts !== null && ts >= bounds.startMs && ts < bounds.endMs;
      })
      .sort((a, b) => {
        const ta = toMs(a.publishedAt) ?? toMs(a.createdAt) ?? 0;
        const tb = toMs(b.publishedAt) ?? toMs(b.createdAt) ?? 0;
        return tb - ta;
      });

    let totalWords = 0;
    const postHighlights = periodPosts.slice(0, 6).map((row) => {
      const words =
        row.wordCount && row.wordCount > 0
          ? row.wordCount
          : (row.content ?? "").replace(/\s+/g, "").length;
      return {
        title: row.title,
        slug: row.slug,
        wordCount: words,
        views: row.views ?? 0,
      };
    });
    for (const row of periodPosts) {
      const words =
        row.wordCount && row.wordCount > 0
          ? row.wordCount
          : (row.content ?? "").replace(/\s+/g, "").length;
      totalWords += words;
    }

    const readingBooks = books.filter((b) => b.status === "reading");
    const finishedBooks = books.filter((b) => b.status === "done");

    const watchingItems = watches.filter((w) => w.status === "watching");
    const watchedItems = watches.filter((w) => w.status === "done");

    const activeGames = games.filter((g) => {
      const upd = toMs(g.updatedAt);
      const started = g.startedAt;
      const finished = g.finishedAt;
      const inRange =
        (upd !== null && upd >= bounds.startMs && upd < bounds.endMs) ||
        (started !== null && started >= bounds.startMs && started < bounds.endMs) ||
        (finished !== null && finished >= bounds.startMs && finished < bounds.endMs);
      return inRange && (g.status === "playing" || g.status === "done");
    });

    const playingGames = activeGames.filter((g) => g.status === "playing");
    const finishedGames = activeGames.filter((g) => g.status === "done");
    const totalGameHours = round1(
      activeGames.reduce((acc, g) => acc + (Number(g.hours) || 0), 0),
    );

    const collectionKindMap = new Map<string, number>();
    for (const item of collectionsInPeriod) {
      const k = item.kind || "link";
      collectionKindMap.set(k, (collectionKindMap.get(k) ?? 0) + 1);
    }

    const trackedAsOfPeriod = watchesMarket.filter((m) => {
      const created = toMs(m.createdAt);
      return created === null || created < bounds.endMs;
    });

    const publicMetrics: PublicReportMetrics = {
      posts: {
        publishedCount: periodPosts.length,
        totalWords,
        highlights: postHighlights,
      },
      chatters: {
        count: chattersInPeriod.length,
      },
      library: {
        readingCount: readingBooks.length,
        finishedCount: finishedBooks.length,
        highlights: books
          .filter((b) => b.status === "reading" || b.status === "done")
          .slice(0, 6)
          .map((b) => ({
            title: b.title,
            author: b.author,
            status: b.status,
            rating: b.rating,
          })),
      },
      watch: {
        watchingCount: watchingItems.length,
        watchedCount: watchedItems.length,
        highlights: watches
          .filter((w) => w.status === "watching" || w.status === "done")
          .slice(0, 6)
          .map((w) => ({
            title: w.title,
            kind: w.kind,
            status: w.status,
            rating: w.rating,
            progress: w.progress,
          })),
      },
      games: {
        playingCount: playingGames.length,
        finishedCount: finishedGames.length,
        totalHours: totalGameHours,
        highlights: activeGames.slice(0, 6).map((g) => ({
          title: g.title,
          platform: g.platform,
          status: g.status,
          hours: round1(Number(g.hours) || 0),
          rating: g.rating,
        })),
      },
      collections: {
        addedCount: collectionsInPeriod.length,
        byKind: [...collectionKindMap.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([kind, count]) => ({ kind, count })),
      },
      market: {
        trackedCount: trackedAsOfPeriod.length,
        cnCount: trackedAsOfPeriod.filter(
          (m) => m.market === "cn" && m.kind !== "fund",
        ).length,
        usCount: trackedAsOfPeriod.filter((m) => m.market === "us").length,
        fundCount: trackedAsOfPeriod.filter((m) => m.kind === "fund").length,
      },
      ledger: ledgerData.publicLedger,
    };

    return {
      bounds,
      publicMetrics,
      privateLedger: ledgerData.privateLedger,
    };
  }

  async function requestAiNarrative(
    bounds: PeriodBounds,
    metrics: PublicReportMetrics,
  ): Promise<{ narrative: string; source: "deepseek" | "template" }> {
    let runtime: AssistantRuntimeConfig;
    try {
      runtime = await loadConfig(db);
    } catch {
      return {
        narrative: buildTemplateNarrative(bounds, metrics),
        source: "template",
      };
    }

    if (!runtime.apiKey || runtime.mockMode) {
      return {
        narrative: buildTemplateNarrative(bounds, metrics),
        source: "template",
      };
    }

    const deepseekRoot = normalizeApiRoot(
      runtime.baseUrl,
      "https://api.deepseek.com",
    );
    const systemPrompt =
      "你是站长的私人量化生活复盘主笔，文风现代极简、克制、有书卷气与洞察力（类似 Linear / Readwise 年度信质感）。" +
      "请根据给定的真实周度或年度量化指标，撰写 2~3 段结构清晰、克制有洞见的复盘短评（纯文本段落，不要使用夸张口号或二次元语气）。" +
      "安全红线：绝对不要编造数据，绝对不要在文中出现任何具体人民币金额数字，财务维度仅可引用百分比形式的储蓄率与消费结构占比。";

    const userPrompt = JSON.stringify(
      {
        period: bounds.periodKey,
        kind: bounds.kind,
        title: bounds.title,
        range: bounds.rangeLabel,
        metrics,
      },
      null,
      2,
    );

    try {
      const response = await fetchFn(`${deepseekRoot}/anthropic/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": runtime.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: runtime.model || "deepseek-flash",
          max_tokens: 900,
          system: systemPrompt,
          messages: [
            {
              role: "user",
              content: `请为以下周期指标撰写量化生活复盘评述：\n${userPrompt}`,
            },
          ],
        }),
      });

      if (response.ok) {
        const data = (await response.json()) as {
          content?: Array<{ type?: string; text?: string }>;
          choices?: Array<{ message?: { content?: string } }>;
        };
        const anthropicText = Array.isArray(data.content)
          ? data.content
              .filter((block) => block && (block.type === "text" || typeof block.text === "string"))
              .map((block) => block.text ?? "")
              .join("\n")
              .trim()
          : "";
        const openaiText = data.choices?.[0]?.message?.content?.trim() ?? "";
        const resolved = anthropicText || openaiText;
        if (resolved.length > 10) {
          return { narrative: resolved, source: "deepseek" };
        }
      }
    } catch {
      // Fall back to deterministic humanist narrative when upstream is unreachable
    }

    return {
      narrative: buildTemplateNarrative(bounds, metrics),
      source: "template",
    };
  }

  function rowToPublicView(
    row: typeof lifeReport.$inferSelect,
  ): LifeReportView {
    let parsedMetrics: unknown = {};
    try {
      parsedMetrics = JSON.parse(row.metricsJson || "{}");
    } catch {
      parsedMetrics = {};
    }
    let bounds: PeriodBounds;
    try {
      bounds = resolvePeriodBounds(row.periodKey);
    } catch {
      bounds = {
        periodKey: row.periodKey,
        kind: row.kind === "annual" ? "annual" : "weekly",
        title: row.title,
        rangeLabel: row.periodKey,
        startMs: row.createdAt,
        endMs: row.updatedAt,
      };
    }
    return {
      id: row.id,
      periodKey: row.periodKey,
      kind: row.kind === "annual" ? "annual" : "weekly",
      title: row.title || bounds.title,
      rangeLabel: bounds.rangeLabel,
      startMs: bounds.startMs,
      endMs: bounds.endMs,
      metrics: sanitizePublicMetrics(parsedMetrics),
      narrative: row.narrative,
      isPublic: Boolean(row.isPublic),
      archived: true,
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  return {
    /**
     * 公开脱敏实时计算指定周期指标（绝不包含具体人民币收支金额）。
     */
    async getPublicPeriodReport(
      periodKey: string,
      kindHint?: ReportKind,
    ): Promise<LifeReportView> {
      const { bounds, publicMetrics } = await computePeriodMetrics(
        periodKey,
        kindHint,
      );
      const [saved] = await db
        .select()
        .from(lifeReport)
        .where(eq(lifeReport.periodKey, bounds.periodKey))
        .limit(1);

      return {
        id: saved?.id ?? null,
        periodKey: bounds.periodKey,
        kind: bounds.kind,
        title: saved?.title || bounds.title,
        rangeLabel: bounds.rangeLabel,
        startMs: bounds.startMs,
        endMs: bounds.endMs,
        metrics: publicMetrics,
        narrative:
          saved && saved.narrative.trim().length > 0
            ? saved.narrative
            : buildTemplateNarrative(bounds, publicMetrics),
        isPublic: saved ? Boolean(saved.isPublic) : true,
        archived: Boolean(saved),
        updatedAt: saved ? new Date(saved.updatedAt).toISOString() : null,
      };
    },

    /**
     * 仅限站长管理员态查询完整账本收支金额明细。
     */
    async getAdminPrivateLedger(
      periodKey: string,
      kindHint?: ReportKind,
    ): Promise<PrivateLedgerBreakdown> {
      await ensurePhase2TablesOnTurso();
      const bounds = resolvePeriodBounds(periodKey, kindHint);
      const { privateLedger } = await computeLedgerInternal(bounds);
      return privateLedger;
    },

    /**
     * 服务端首屏直出数据包：实时本周概览 + 本年累计长卷 + 历史已归档公开报告列表。
     */
    async getPublicBundle(now: Date | number = Date.now()): Promise<ReportsPublicBundle> {
      await ensurePhase2TablesOnTurso();
      const weekKey = formatIsoWeekKey(now);
      const yearKey = formatYearKey(now);

      const [currentWeek, currentYear, archivedRows] = await Promise.all([
        this.getPublicPeriodReport(weekKey, "weekly"),
        this.getPublicPeriodReport(yearKey, "annual"),
        db
          .select()
          .from(lifeReport)
          .where(eq(lifeReport.isPublic, true))
          .orderBy(desc(lifeReport.periodKey), desc(lifeReport.updatedAt))
          .limit(48),
      ]);

      return {
        generatedAt: new Date(typeof now === "number" ? now : now.getTime()).toISOString(),
        currentWeek,
        currentYear,
        archive: archivedRows.map(rowToPublicView),
      };
    },

    /**
     * 汇总跨表真实指标，调用 DeepSeek 生成克制有洞见的周度/年度复盘写入 life_report，
     * 并在 pushFeishu === true 时同步推送飞书群机器人。
     */
    async generateAndSaveReport(
      input: GenerateReportInput,
    ): Promise<GenerateReportResult> {
      const { bounds, publicMetrics } = await computePeriodMetrics(
        input.periodKey,
        input.kind,
      );
      const { narrative, source } = await requestAiNarrative(
        bounds,
        publicMetrics,
      );
      const now = Date.now();
      const serializedMetrics = JSON.stringify(publicMetrics);

      const [saved] = await db
        .insert(lifeReport)
        .values({
          periodKey: bounds.periodKey,
          kind: bounds.kind,
          title: bounds.title,
          metricsJson: serializedMetrics,
          narrative,
          isPublic: true,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: lifeReport.periodKey,
          set: {
            kind: bounds.kind,
            title: bounds.title,
            metricsJson: serializedMetrics,
            narrative,
            updatedAt: now,
          },
        })
        .returning();

      if (!saved) {
        throw errors.internal("保存量化复盘报告失败");
      }

      const reportView = rowToPublicView(saved);
      // Use freshly computed live metrics
      reportView.metrics = publicMetrics;

      let pushed = false;
      let pushResult: NotifyResult | undefined;

      if (input.pushFeishu) {
        const fields: Array<{ label: string; value: string }> = [
          { label: "统计周期", value: `${bounds.periodKey} (${bounds.rangeLabel})` },
          {
            label: "创作产出",
            value: `${publicMetrics.posts.publishedCount} 篇 · ${publicMetrics.posts.totalWords.toLocaleString("zh-CN")} 字 · 说说 ${publicMetrics.chatters.count} 条`,
          },
          {
            label: "阅读与视听",
            value: `在读 ${publicMetrics.library.readingCount}/读完 ${publicMetrics.library.finishedCount} · 影视 ${publicMetrics.watch.watchingCount + publicMetrics.watch.watchedCount} 部 · 游戏 ${publicMetrics.games.totalHours}h`,
          },
          {
            label: "储蓄率与观察池",
            value: `储蓄率 ${publicMetrics.ledger.savingsRatePct !== null ? `${publicMetrics.ledger.savingsRatePct}%` : "—"} · 自选标的 ${publicMetrics.market.trackedCount} 只`,
          },
        ];

        const notifyFn =
          deps.notify ??
          ((payload) => createNotificationsService(db).notify({ ...payload, channels: payload.channels ?? ["feishu"] }));

        pushResult = await notifyFn({
          eventKey: "manual",
          level: "info",
          title: bounds.title,
          body: narrative,
          channels: ["feishu"],
          force: true,
          fields,
        });
        pushed = pushResult.sent;
      }

      return {
        report: reportView,
        aiSource: source,
        pushed,
        pushResult,
      };
    },
  };
}

export type ReportsService = ReturnType<typeof createReportsService>;

export function getReportsService(): ReportsService {
  return createReportsService(getDb(), {
    notify: (payload) =>
      getNotificationsService().notify({
        ...payload,
        channels: payload.channels ?? ["feishu"],
      }),
  });
}

/**
 * 供 `/api/assistant/proxy/reports` 接入的统一站长管理动作处理器。
 */
export async function handleReportsAdminAction(
  body: Record<string, unknown>,
  db?: AppDatabase,
): Promise<unknown> {
  const service = db ? createReportsService(db) : getReportsService();
  const action = typeof body.action === "string" ? body.action : "generate";

  if (action === "admin-ledger") {
    const weekKey =
      typeof body.weekKey === "string" && body.weekKey.trim()
        ? body.weekKey.trim()
        : formatIsoWeekKey();
    const yearKey =
      typeof body.yearKey === "string" && body.yearKey.trim()
        ? body.yearKey.trim()
        : formatYearKey();
    const [weekLedger, yearLedger] = await Promise.all([
      service.getAdminPrivateLedger(weekKey, "weekly"),
      service.getAdminPrivateLedger(yearKey, "annual"),
    ]);
    return { ok: true, weekLedger, yearLedger };
  }

  const periodKey =
    typeof body.periodKey === "string" && body.periodKey.trim()
      ? body.periodKey.trim()
      : body.kind === "annual"
        ? formatYearKey()
        : formatIsoWeekKey();
  const kind: ReportKind | undefined =
    body.kind === "annual"
      ? "annual"
      : body.kind === "weekly"
        ? "weekly"
        : undefined;
  const pushFeishu = Boolean(body.pushFeishu);

  const generated = await service.generateAndSaveReport({
    periodKey,
    kind,
    pushFeishu,
  });

  return {
    ok: true,
    ...generated,
  };
}
