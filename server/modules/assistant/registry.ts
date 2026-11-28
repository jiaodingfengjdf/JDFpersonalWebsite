import "server-only";
import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { count } from "drizzle-orm";
import { ledgerDate, parseLedgerDate } from "@/lib/ledger-date";
import {
  revalidateBookmarks,
  revalidateChatters,
  revalidatePosts,
  revalidateTaxonomy,
} from "@/lib/revalidate";
import { getDb } from "@/server/db/client";
import { chatterComment, comment, photo } from "@/server/db/schema";
import type { AppDatabase } from "@/server/db/types";
import { env } from "@/server/env";
import { createAlbumsService } from "@/server/modules/albums/service";
import { createAnalyticsService } from "@/server/modules/analytics/service";
import { createBookmarksService } from "@/server/modules/bookmarks/service";
import { createCategoriesService } from "@/server/modules/categories/service";
import { createChattersService } from "@/server/modules/chatters/service";
import {
  collectionKind,
  type CollectionKind,
} from "@/server/modules/collection/contracts";
import { createCollectionService } from "@/server/modules/collection/service";
import type { ReviewStatus } from "@/server/modules/comments/contracts";
import { createCommentsService } from "@/server/modules/comments/service";
import { createFeedService } from "@/server/modules/feed/service";
import {
  gameStatus,
  type GameStatus,
} from "@/server/modules/games/contracts";
import { createGamesService } from "@/server/modules/games/service";
import {
  currentMonth,
  createLedgerService,
  type LedgerAccount,
  type LedgerCategory,
  type LedgerKind,
} from "@/server/modules/ledger";
import {
  bookStatus,
  isSafeCoverUrl,
  type BookStatus,
} from "@/server/modules/library/contracts";
import { createLibraryService } from "@/server/modules/library/service";
import { createMarketService } from "@/server/modules/market/service";
import { createNbaService } from "@/server/modules/nba/service";
import {
  CHANNEL_TYPES,
  NOTIFICATION_LEVELS,
  type ChannelType,
  type NotificationLevel,
} from "@/server/modules/notifications/contracts";
import { createNotificationsService } from "@/server/modules/notifications/service";
import { createPodcastService } from "@/server/modules/podcast/service";
import { createPostsService } from "@/server/modules/posts/service";
import { searchCross } from "@/server/modules/search/cross";
import { createSearchService } from "@/server/modules/search/service";
import { createVisitorsService } from "@/server/modules/visitors/service";
import {
  watchKind,
  watchStatus,
  type WatchStatus,
} from "@/server/modules/watch/contracts";
import { createWatchService } from "@/server/modules/watch/service";

/* ------------------------------------------------------------------ */
/* 统一工具契约（供 /assistant 与全局 CopilotDrawer 共用）               */
/* ------------------------------------------------------------------ */

export interface ServerToolSchema {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  write?: boolean;
}

export interface ServerToolProposalField {
  label: string;
  value: string;
}

export interface ServerToolProposal {
  proposalToken: string;
  tool: string;
  title: string;
  summary: string;
  fields: ServerToolProposalField[];
}

export type ServerToolResponse =
  | {
      ok: true;
      status: "executed";
      content: string;
      data?: unknown;
    }
  | {
      ok: true;
      status: "pending_confirm";
      content: string;
      proposal: ServerToolProposal;
    }
  | {
      ok: true;
      status: "confirmed";
      content: string;
      data?: unknown;
    }
  | {
      ok: false;
      status: "error";
      content: string;
      data?: unknown;
    };

export interface ServerToolActor {
  id: number;
  username?: string;
}

export interface ExecuteServerToolInput {
  mode?: "call";
  name: string;
  input?: Record<string, unknown>;
}

const PROPOSAL_TTL_MS = 10 * 60 * 1000;
const consumedTokens = new Map<string, number>();

interface ProposalPayload {
  nonce: string;
  adminId: number;
  tool: string;
  resolvedArgs: Record<string, unknown>;
  exp: number;
}

function signingSecret(): string {
  return env.AUTH_SECRET || "dev-assistant-secret";
}

function pruneConsumedTokens(now: number): void {
  if (consumedTokens.size < 200) return;
  for (const [nonce, exp] of consumedTokens) {
    if (exp <= now) consumedTokens.delete(nonce);
  }
}

export function signProposalToken(payload: Omit<ProposalPayload, "nonce">): string {
  const full: ProposalPayload = {
    ...payload,
    nonce: crypto.randomBytes(12).toString("base64url"),
  };
  const body = Buffer.from(JSON.stringify(full), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", signingSecret())
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

function verifyProposalToken(
  token: string,
  adminId: number,
): { ok: true; payload: ProposalPayload } | { ok: false; reason: string } {
  const trimmed = (token || "").trim();
  const parts = trimmed.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: "确认凭证格式无效" };
  }
  const [body, sig] = parts;
  const expected = crypto
    .createHmac("sha256", signingSecret())
    .update(body)
    .digest("base64url");

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: "确认凭证签名校验失败，请重新让助理生成确认卡片" };
  }

  let parsed: ProposalPayload;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ProposalPayload;
  } catch {
    return { ok: false, reason: "确认凭证载荷损坏" };
  }

  const now = Date.now();
  if (!parsed || typeof parsed.exp !== "number" || parsed.exp <= now) {
    return { ok: false, reason: "该确认卡片已超过 10 分钟有效期，请重新发起操作" };
  }
  if (parsed.adminId !== adminId) {
    return { ok: false, reason: "确认凭证与当前登录的站长账号不匹配" };
  }
  if (!parsed.nonce || consumedTokens.has(parsed.nonce)) {
    return { ok: false, reason: "该操作已确认执行过，请勿重复提交" };
  }

  return { ok: true, payload: parsed };
}

/* ------------------------------------------------------------------ */
/* 通用参数与模糊匹配辅助函数                                          */
/* ------------------------------------------------------------------ */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readStr(input: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) return val.trim();
    if (typeof val === "number" && Number.isFinite(val)) return String(val);
  }
  return "";
}

function readNum(input: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const val = input[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val === "string" && val.trim()) {
      const cleaned = val.trim().replace(/^[¥￥$]/, "").replace(/,/g, "");
      const num = Number(cleaned);
      if (Number.isFinite(num)) return num;
    }
  }
  return null;
}

function readIntBounded(
  input: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = readNum(input, key);
  if (num === null) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function readStringArray(
  input: Record<string, unknown>,
  key: string,
  maxCount = 15,
  maxLen = 40,
): string[] {
  const raw = input[key];
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，、\s]+/)
      : [];
  const out: string[] = [];
  for (const entry of items) {
    if (typeof entry !== "string") continue;
    const clean = entry.trim().slice(0, maxLen);
    if (!clean || out.includes(clean)) continue;
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out;
}

function formatMoney(amount: number, currency: "CNY" | "USD" = "CNY"): string {
  const sign = currency === "USD" ? "$" : "¥";
  return `${sign}${amount.toFixed(2)}`;
}

function formatCnTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(ms);
}

function fuzzyPick<T>(
  list: T[],
  query: string,
  getName: (item: T) => string,
): T | undefined {
  const q = query.trim().toLowerCase();
  if (!q || list.length === 0) return undefined;
  return (
    list.find((item) => getName(item).toLowerCase() === q) ??
    list.find((item) => getName(item).toLowerCase().includes(q)) ??
    list.find((item) => q.includes(getName(item).toLowerCase()))
  );
}

function safeRevalidatePath(routePath: string): void {
  try {
    revalidatePath(routePath);
  } catch {
    // 非 Next 请求上下文（如 Vitest 单元测试）安全忽略
  }
}

function slugifyTitle(title: string, explicitSlug: string): string {
  const raw = (explicitSlug || title)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5\s-_]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const ascii = raw.replace(/[^\x00-\x7F]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (ascii.length >= 3) return ascii.slice(0, 120);
  const stamp = ledgerDate().replace(/-/g, "");
  const suffix = crypto.createHash("sha1").update(title + Date.now()).digest("hex").slice(0, 6);
  return `draft-${stamp}-${suffix}`;
}

function buildPendingConfirm(
  adminId: number,
  tool: string,
  title: string,
  summary: string,
  fields: ServerToolProposalField[],
  resolvedArgs: Record<string, unknown>,
): ServerToolResponse {
  const proposalToken = signProposalToken({
    adminId,
    tool,
    resolvedArgs,
    exp: Date.now() + PROPOSAL_TTL_MS,
  });
  return {
    ok: true,
    status: "pending_confirm",
    content: `已生成「${title}」待确认卡片（${summary}），请告知用户核对卡片信息并点击「确认执行」完成写入。`,
    proposal: {
      proposalToken,
      tool,
      title,
      summary,
      fields,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 11 个全站工具 Schema 定义                                            */
/* ------------------------------------------------------------------ */

const SERVER_TOOL_SCHEMAS: ServerToolSchema[] = [
  {
    name: "site_overview",
    write: false,
    description:
      "聚合全站仪表盘总览：已发布与草稿文章数、说说数、评论数、相册与照片数、访客与近7日PV/UV、本月账本收支结余、自选股与持仓盈亏概览、在读书籍/在看影视/在玩游戏、最近未读资讯数。用户问「网站最近怎么样」「给我今日简报/全局总览」时调用。",
    input_schema: {
      type: "object",
      properties: {
        liveQuotes: {
          type: "boolean",
          description: "是否拉取实时行情报价，默认 true。",
        },
      },
    },
  },
  {
    name: "site_search",
    write: false,
    description:
      "全站关键词检索或单篇博客全文读取。传 query 时结合 FTS5 搜索文章并跨模块搜索收藏、书架、影视、游戏、新闻、说说、播客、行情、NBA；传 postSlug（或 postId）时直接读取该篇文章完整 Markdown 正文（含草稿）。",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "全站搜索关键词，多个词可用空格分隔。",
        },
        postSlug: {
          type: "string",
          description: "文章 slug，传入后直接返回该篇文章的完整 Markdown 正文与元信息。",
        },
        postId: {
          type: "integer",
          description: "可选文章数字 ID，传入后读取该篇文章完整正文。",
        },
        limit: {
          type: "integer",
          description: "最多返回条数，1-20，默认 8。",
        },
      },
    },
  },
  {
    name: "ledger_query",
    write: false,
    description:
      "查询个人账本：账户列表及实时余额、收支分类列表、指定月份（YYYY-MM）收支汇总与分类占比、预算执行进度、最近流水明细。",
    input_schema: {
      type: "object",
      properties: {
        month: {
          type: "string",
          description: "查询月份，格式 YYYY-MM（默认当月）。",
        },
        kind: {
          type: "string",
          enum: ["expense", "income"],
          description: "按支出 expense 或收入 income 筛选流水。",
        },
        account: {
          type: "string",
          description: "可选账户名称或 ID 筛选（如「微信」「支付宝」）。",
        },
        category: {
          type: "string",
          description: "可选分类名称或 ID 筛选（如「餐饮」「交通」）。",
        },
        keyword: {
          type: "string",
          description: "按商户或备注关键词搜索流水。",
        },
        limit: {
          type: "integer",
          description: "流水明细返回条数，1-50，默认 15。",
        },
      },
    },
  },
  {
    name: "market_query",
    write: false,
    description:
      "查询投研行情终端：全部自选股/基金/指数实时报价、持仓份额/成本/市值/盈亏汇总（CNY/USD 分币种）、全球核心大盘指数、涨跌预警规则列表。",
    input_schema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["all", "holdings", "indices", "alerts"],
          description: "查询范围：all 全部（默认）、holdings 仅持仓、indices 大盘指数、alerts 预警规则。",
        },
        symbol: {
          type: "string",
          description: "可选代码或名称过滤（如 600519、AAPL、沪深300）。",
        },
      },
    },
  },
  {
    name: "life_tracker_query",
    write: false,
    description:
      "读取站长各生活与运营模块详情列表及统计：书架(library)、追剧片单(watch)、游戏库(games)、收藏夹与导航(bookmarks)、NBA赛程与关注球队(nba)、RSS资讯(news)、播客(podcast)、相册(albums)、访客与流量分析(visitors)、文章与说说评论(comments)。",
    input_schema: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          enum: [
            "library",
            "watch",
            "games",
            "bookmarks",
            "nba",
            "news",
            "podcast",
            "albums",
            "visitors",
            "comments",
          ],
          description: "要查询的模块域。",
        },
        status: {
          type: "string",
          description:
            "可选状态过滤（如书架 reading/done/unread，影视 want/watching/done，游戏 playing/done/backlog，资讯 unread/starred，评论 pending/approved）。",
        },
        keyword: {
          type: "string",
          description: "可选标题或正文关键词过滤。",
        },
        limit: {
          type: "integer",
          description: "最多返回条数，1-50，默认 15。",
        },
      },
      required: ["domain"],
    },
  },
  {
    name: "ledger_add_transaction",
    write: true,
    description:
      "自然语言记账（两阶段二次确认写入）：新增一笔支出或收入流水。金额单位为「元」（如 35.5 表示 35.50 元），支持按名称自动匹配账户（现金/微信/支付宝/银行卡）与分类（餐饮/交通/购物/工资等）。调用后生成待确认卡片，由用户点击确认后真正落库。",
    input_schema: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: ["expense", "income"],
          description: "收支类型：expense 支出，income 收入。",
        },
        amount: {
          type: "number",
          description: "金额（单位：元，正数，保留最多两位小数，例如 28.5）。",
        },
        account: {
          type: "string",
          description: "可选账户名称（如「微信」「支付宝」「现金」「银行卡」），不传自动取默认账户。",
        },
        category: {
          type: "string",
          description: "可选分类名称（如「餐饮」「交通」「购物」「工资」），自动模糊匹配现有分类。",
        },
        merchant: {
          type: "string",
          description: "可选商户或交易对方名称。",
        },
        note: {
          type: "string",
          description: "可选备注说明。",
        },
        occurredAt: {
          type: "string",
          description: "可选发生日期 YYYY-MM-DD 或 ISO 时间，默认当前时间。",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "可选标签数组。",
        },
      },
      required: ["type", "amount"],
    },
  },
  {
    name: "moment_publish",
    write: true,
    description:
      "发布一条说说动态到 /moments（两阶段二次确认写入）。调用后生成预览确认卡，站长点击确认后正式发布。",
    input_schema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description: "说说正文内容（纯文本或轻量换行）。",
        },
        mood: {
          type: "string",
          description: "可选心情状态词（如「思考」「愉快」「专注」）。",
        },
        images: {
          type: "array",
          items: { type: "string" },
          description: "可选配图 URL 列表。",
        },
        status: {
          type: "string",
          enum: ["published", "draft"],
          description: "发布状态，默认 published。",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "post_save_draft",
    write: true,
    description:
      "创建或更新一篇博客文章草稿（status 固定为 draft，两阶段二次确认写入）。适合帮站长起草技术文章、读书笔记、周报并存进后台文章草稿箱。",
    input_schema: {
      type: "object",
      properties: {
        postId: {
          type: "integer",
          description: "可选已有文章 ID；传入时更新该文章草稿，不传则新建草稿。",
        },
        title: {
          type: "string",
          description: "文章标题。",
        },
        slug: {
          type: "string",
          description: "可选英文 URL slug（如 nextjs-turso-notes），不传则自动生成。",
        },
        description: {
          type: "string",
          description: "文章摘要简介。",
        },
        content: {
          type: "string",
          description: "完整 Markdown 正文。",
        },
        category: {
          type: "string",
          description: "可选文章分类名称或 slug（模糊匹配已有分类）。",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "可选文章标签列表。",
        },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "bookmark_add",
    write: true,
    description:
      "新增一条收藏条目到全站收藏夹（collection 模块，两阶段二次确认写入）。支持网页链接、影视、音乐、书籍、好物、灵感等。",
    input_schema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "收藏标题。",
        },
        url: {
          type: "string",
          description: "可选网页链接 http(s)://...。",
        },
        kind: {
          type: "string",
          enum: ["link", "movie", "music", "book", "product", "idea"],
          description: "收藏类型，默认 link。",
        },
        summary: {
          type: "string",
          description: "摘要或推荐备注。",
        },
        author: {
          type: "string",
          description: "可选作者或来源。",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "可选标签数组。",
        },
        isPublic: {
          type: "boolean",
          description: "是否公开展示，默认 true。",
        },
      },
      required: ["title"],
    },
  },
  {
    name: "life_tracker_update",
    write: true,
    description:
      "新增或更新书架(library)、追剧片单(watch)或游戏库(games)条目的状态、进度、评分或短评（两阶段二次确认写入）。同名条目自动匹配更新，不存在则新建。",
    input_schema: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          enum: ["library", "watch", "games"],
          description: "目标模块：library 书架、watch 影视片单、games 游戏库。",
        },
        id: {
          type: "integer",
          description: "可选已有条目 ID；不传则按 title 自动匹配已有条目。",
        },
        title: {
          type: "string",
          description: "书名 / 影视名 / 游戏名称。",
        },
        status: {
          type: "string",
          description:
            "状态：library 为 unread|reading|done|dropped；watch 为 want|watching|done|dropped；games 为 playing|done|backlog|dropped。",
        },
        progress: {
          type: "string",
          description: "进度：书架可填百分比数字（如 65 或 65%），影视填如「S01E06 / 第8集」，游戏可填游玩小时数。",
        },
        hours: {
          type: "number",
          description: "游戏游玩时长（小时，仅 games 使用）。",
        },
        rating: {
          type: "integer",
          minimum: 0,
          maximum: 5,
          description: "评分 0-5 星（0 表示未评分）。",
        },
        note: {
          type: "string",
          description: "短评或阅读/观影/游玩感想。",
        },
        author: {
          type: "string",
          description: "作者（library 使用）。",
        },
        category: {
          type: "string",
          description: "书籍分类（library 使用）。",
        },
        kind: {
          type: "string",
          enum: ["movie", "tv", "anime"],
          description: "影视类型（watch 使用，默认 movie）。",
        },
        platform: {
          type: "string",
          description: "游戏平台（games 使用，如 PC / PS5 / Switch）。",
        },
        year: {
          type: "integer",
          description: "上映年份（watch 使用）。",
        },
      },
      required: ["domain", "title"],
    },
  },
  {
    name: "send_feishu_notification",
    write: true,
    description:
      "主动推送一条通知卡片到站长飞书机器人或已启用的通知渠道（如发送每日收支简报、持仓复盘、待办汇总，两阶段二次确认发送）。",
    input_schema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "通知卡片标题（1-200 字）。",
        },
        body: {
          type: "string",
          description: "通知正文（支持飞书 Markdown，最多 4000 字）。",
        },
        level: {
          type: "string",
          enum: ["info", "warning", "critical"],
          description: "通知级别（蓝色 info / 橙色 warning / 红色 critical），默认 info。",
        },
        channels: {
          type: "array",
          items: {
            type: "string",
            enum: ["feishu", "telegram", "email", "webhook"],
          },
          description: "可选指定发送渠道，默认优先发送到已启用配置的飞书或全部已启用渠道。",
        },
        link: {
          type: "string",
          description: "可选详情跳转链接。",
        },
      },
      required: ["title", "body"],
    },
  },
];

export function listServerToolSchemas(): ServerToolSchema[] {
  return SERVER_TOOL_SCHEMAS;
}

/* ------------------------------------------------------------------ */
/* 5 个只读工具实现                                                     */
/* ------------------------------------------------------------------ */

async function runSiteOverview(
  input: Record<string, unknown>,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const liveQuotes = input.liveQuotes !== false;
  const postsService = createPostsService(db);
  const chattersService = createChattersService(db);
  const albumsService = createAlbumsService(db);
  const visitorsService = createVisitorsService(db);
  const analyticsService = createAnalyticsService(db);
  const ledgerService = createLedgerService(db);
  const marketService = createMarketService(db);
  const libraryService = createLibraryService(db);
  const watchService = createWatchService(db);
  const gamesService = createGamesService(db);
  const feedService = createFeedService(db);

  const month = currentMonth();

  const [
    publishedPosts,
    draftPosts,
    publishedChatters,
    postCommentCountRows,
    chatterCommentCountRows,
    albums,
    photoCountRows,
    visitorTotal,
    analytics7d,
    ledgerSummary,
    marketOverview,
    books,
    watches,
    games,
    unreadFeed,
  ] = await Promise.all([
    postsService.count("published"),
    postsService.count("draft"),
    chattersService.count("published"),
    db.select({ value: count() }).from(comment),
    db.select({ value: count() }).from(chatterComment),
    albumsService.list(),
    db.select({ value: count() }).from(photo),
    visitorsService.count(),
    analyticsService.overview(7).catch(() => null),
    ledgerService.summary(month),
    liveQuotes
      ? marketService.overview({ record: false }).catch(async () => ({
          items: [],
          totals: [],
          total_value: null,
          total_cost: 0,
          total_profit: null,
          unpriced_holdings: 0,
          fetched_at: new Date().toISOString(),
        }))
      : marketService.watches().then((rows) => ({
          items: rows.map((w) => ({
            id: w.id,
            kind: w.kind,
            market: w.market,
            code: w.code,
            name: w.name || w.code,
            price: 0,
            change: 0,
            change_pct: 0,
            currency: w.market === "us" ? "USD" : "CNY",
            cost: w.cost,
            shares: w.shares,
            market_value: null,
            profit: null,
            profit_pct: null,
          })),
          totals: [],
          total_value: null,
          total_cost: 0,
          total_profit: null,
          unpriced_holdings: 0,
          fetched_at: new Date().toISOString(),
        })),
    libraryService.list(),
    watchService.list(),
    gamesService.list(),
    feedService.listPage({ unread: true, limit: 5 }).catch(() => ({
      items: [],
      total: 0,
      hasMore: false,
    })),
  ]);

  const totalComments =
    (postCommentCountRows[0]?.value ?? 0) + (chatterCommentCountRows[0]?.value ?? 0);
  const photoCount = photoCountRows[0]?.value ?? 0;
  const readingBooks = books.filter((b) => b.status === "reading");
  const watchingItems = watches.filter((w) => w.status === "watching");
  const playingGames = games.filter((g) => g.status === "playing");

  const lines: string[] = [
    `# 全站实时总览（${ledgerDate()}）`,
    "",
    "## 内容与流量",
    `- 文章：已发布 ${publishedPosts} 篇，草稿 ${draftPosts} 篇`,
    `- 说说动态：${publishedChatters} 条 · 全站评论：${totalComments} 条`,
    `- 相册：${albums.length} 个（共 ${photoCount} 张照片）`,
    `- 累计访客记录：${visitorTotal} 条${
      analytics7d
        ? `（近 7 日 PV ${analytics7d.totals.pv} / UV ${analytics7d.totals.uv}）`
        : ""
    }`,
    "",
    `## 本月账本（${ledgerSummary.month}）`,
    `- 收入：${formatMoney(ledgerSummary.income)} · 支出：${formatMoney(ledgerSummary.expense)} · 结余：${formatMoney(ledgerSummary.balance)}`,
    `- 活跃账户（${ledgerSummary.accounts.length} 个）：${
      ledgerSummary.accounts
        .map((a) => `${a.name} ${formatMoney(a.balance, a.currency)}`)
        .join("、") || "暂无"
    }`,
    "",
    "## 投研与持仓",
    `- 自选标的：共 ${marketOverview.items.length} 只`,
  ];

  if (marketOverview.totals.length > 0) {
    for (const t of marketOverview.totals) {
      const valStr = t.value !== null ? formatMoney(t.value, t.currency) : "待估市值";
      const pfStr =
        t.profit !== null
          ? `${t.profit >= 0 ? "+" : ""}${formatMoney(t.profit, t.currency)}`
          : "待计盈亏";
      lines.push(
        `- ${t.currency} 持仓：成本 ${formatMoney(t.cost, t.currency)}，市值 ${valStr}，浮动盈亏 ${pfStr}`,
      );
    }
  }
  for (const item of marketOverview.items.slice(0, 6)) {
    const pct = `${Number(item.change_pct) >= 0 ? "+" : ""}${Number(item.change_pct).toFixed(2)}%`;
    lines.push(`  - ${item.name}（${item.code}）：${item.price || "--"}（${pct}）`);
  }

  lines.push(
    "",
    "## 书影音游与资讯",
    `- 在读书籍（${readingBooks.length}/${books.length}）：${
      readingBooks
        .slice(0, 5)
        .map((b) => `《${b.title}》${b.progress ? `(${Math.round(b.progress.percent)}%)` : ""}`)
        .join("、") || "暂无"
    }`,
    `- 在看影视（${watchingItems.length}/${watches.length}）：${
      watchingItems
        .slice(0, 5)
        .map((w) => `《${w.title}》${w.progress ? `(${w.progress})` : ""}`)
        .join("、") || "暂无"
    }`,
    `- 在玩游戏（${playingGames.length}/${games.length}）：${
      playingGames
        .slice(0, 5)
        .map((g) => `《${g.title}》(${g.hours}h)`)
        .join("、") || "暂无"
    }`,
    `- 未读 RSS 资讯：${unreadFeed.total} 条${
      unreadFeed.items.length > 0
        ? `（最新：${unreadFeed.items.map((n) => n.title).slice(0, 3).join("；")}）`
        : ""
    }`,
  );

  return {
    ok: true,
    status: "executed",
    content: lines.join("\n"),
    data: {
      counts: {
        publishedPosts,
        draftPosts,
        publishedChatters,
        comments: totalComments,
        albums: albums.length,
        photos: photoCount,
        visitors: visitorTotal,
        unreadNews: unreadFeed.total,
      },
      ledger: {
        month: ledgerSummary.month,
        income: ledgerSummary.income,
        expense: ledgerSummary.expense,
        balance: ledgerSummary.balance,
      },
      market: {
        watchCount: marketOverview.items.length,
        totals: marketOverview.totals,
      },
      life: {
        readingBooks: readingBooks.length,
        watchingItems: watchingItems.length,
        playingGames: playingGames.length,
      },
    },
  };
}

async function runSiteSearch(
  input: Record<string, unknown>,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const postsService = createPostsService(db);
  const postSlug = readStr(input, "postSlug", "slug");
  const postIdNum = readNum(input, "postId");
  const limit = readIntBounded(input, "limit", 8, 1, 20);

  if (postSlug || (postIdNum !== null && postIdNum >= 1)) {
    try {
      const detail = postSlug
        ? await postsService.getBySlug(postSlug, { publishedOnly: false })
        : await postsService.getById(Math.round(postIdNum!), { publishedOnly: false });
      const maxChars = 24_000;
      const truncated = detail.content.length > maxChars;
      const body = truncated
        ? `${detail.content.slice(0, maxChars)}\n\n…（正文共 ${detail.content.length} 字，已截取前 ${maxChars} 字）`
        : detail.content;
      const lines = [
        `# ${detail.title}`,
        `- Slug: ${detail.slug}（ID: ${detail.id}）`,
        `- 状态: ${detail.status} · 分类: ${detail.category || "未分类"} · 标签: ${detail.tags.join(", ") || "无"}`,
        `- 浏览: ${detail.views} · 点赞: ${detail.likes} · 字数: ${detail.word_count}`,
        detail.description ? `- 摘要: ${detail.description}` : "",
        "",
        body || "（正文为空）",
      ].filter((line) => line !== "");

      return {
        ok: true,
        status: "executed",
        content: lines.join("\n"),
        data: { post: { ...detail, content: body } },
      };
    } catch {
      return {
        ok: false,
        status: "error",
        content: `未找到对应的文章（${postSlug ? `slug: ${postSlug}` : `id: ${postIdNum}`}），可先用 query 关键词搜索获取准确的 slug。`,
      };
    }
  }

  const query = readStr(input, "query", "q", "keyword");
  if (!query) {
    const recent = await postsService.list({ page: 1, size: limit });
    if (recent.length === 0) {
      return { ok: true, status: "executed", content: "当前站点还没有文章记录。", data: { recent: [] } };
    }
    const lines = [
      `未提供关键词，返回最近 ${recent.length} 篇文章（传 postSlug 可读取完整正文）：`,
      ...recent.map(
        (p) => `- [${p.status}] 《${p.title}》（slug: ${p.slug}）· ${p.category || "未分类"}`,
      ),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { recent } };
  }

  const searchService = createSearchService(db);
  const collectionService = createCollectionService(db);

  const [postResult, crossResult, privateCollections, adminPosts] = await Promise.all([
    searchService.search({ q: query, limit }).catch(() => ({
      query,
      total: 0,
      hits: [],
      fuzzy: true,
    })),
    searchCross(db, query).catch(() => ({ query, total: 0, groups: [] })),
    collectionService
      .list({ q: query, page: 1, size: 5 }, { includePrivate: true })
      .catch(() => ({ items: [], total: 0, counts: {} })),
    postsService.list({ status: "draft", page: 1, size: 20 }).catch(() => []),
  ]);

  const qLower = query.toLowerCase();
  const matchedDrafts = adminPosts.filter(
    (d) =>
      d.title.toLowerCase().includes(qLower) ||
      d.description.toLowerCase().includes(qLower) ||
      d.slug.toLowerCase().includes(qLower),
  );

  const lines: string[] = [`# 全站检索：「${query}」`];

  if (postResult.hits.length > 0 || matchedDrafts.length > 0) {
    lines.push("", `## 博客文章（已发布命中 ${postResult.total} 篇，草稿命中 ${matchedDrafts.length} 篇）`);
    for (const hit of postResult.hits) {
      lines.push(
        `- 《${hit.title}》（slug: \`${hit.slug}\`）${hit.category ? ` [${hit.category}]` : ""}\n  摘要片段：${hit.snippet || hit.description || "无"}`,
      );
    }
    for (const draft of matchedDrafts.slice(0, 5)) {
      lines.push(`- [草稿] 《${draft.title}》（slug: \`${draft.slug}\`，ID: ${draft.id}）`);
    }
  }

  for (const group of crossResult.groups) {
    lines.push("", `## ${group.label}（${group.items.length} 条）`);
    for (const item of group.items.slice(0, limit)) {
      lines.push(`- ${item.title}${item.detail ? ` —— ${item.detail}` : ""}（${item.href}）`);
    }
  }

  const privateOnly = privateCollections.items.filter((c) => !c.is_public);
  if (privateOnly.length > 0) {
    lines.push("", `## 私密收藏命中（${privateOnly.length} 条）`);
    for (const c of privateOnly) {
      lines.push(`- [私密/${c.kind}] ${c.title}${c.url ? ` (${c.url})` : ""}`);
    }
  }

  if (
    postResult.hits.length === 0 &&
    matchedDrafts.length === 0 &&
    crossResult.groups.length === 0 &&
    privateOnly.length === 0
  ) {
    lines.push("", "未在文章或各模块中找到匹配内容，可尝试放宽关键词。");
  } else {
    lines.push("", "提示：如需阅读某篇博客的完整 Markdown 正文，请传入 `postSlug` 再次调用 `site_search`。");
  }

  return {
    ok: true,
    status: "executed",
    content: lines.join("\n"),
    data: {
      posts: postResult.hits,
      drafts: matchedDrafts,
      cross: crossResult.groups,
    },
  };
}

async function runLedgerQuery(
  input: Record<string, unknown>,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const ledgerService = createLedgerService(db);
  const rawMonth = readStr(input, "month");
  const month = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(rawMonth) ? rawMonth : currentMonth();
  const kindRaw = readStr(input, "kind", "type");
  const kind: LedgerKind | undefined =
    kindRaw === "income" || kindRaw === "expense" ? kindRaw : undefined;
  const keyword = readStr(input, "keyword", "q");
  const accountInputStr = readStr(input, "account");
  const categoryInputStr = readStr(input, "category");
  const limit = readIntBounded(input, "limit", 15, 1, 50);

  const [accounts, categories, summary] = await Promise.all([
    ledgerService.accounts(),
    ledgerService.categories(),
    ledgerService.summary(month),
  ]);

  let matchedAccount: LedgerAccount | undefined;
  if (accountInputStr) {
    const asId = Number(accountInputStr);
    matchedAccount = Number.isInteger(asId)
      ? accounts.find((a) => a.id === asId)
      : fuzzyPick(accounts, accountInputStr, (a) => a.name);
  }

  let matchedCategory: LedgerCategory | undefined;
  if (categoryInputStr) {
    const pool = kind ? categories.filter((c) => c.kind === kind) : categories;
    const asId = Number(categoryInputStr);
    matchedCategory = Number.isInteger(asId)
      ? pool.find((c) => c.id === asId)
      : fuzzyPick(pool, categoryInputStr, (c) => c.name);
  }

  const txResult = await ledgerService.transactions({
    month: rawMonth || !keyword ? month : undefined,
    account: matchedAccount?.id,
    category: matchedCategory?.id,
    kind,
    q: keyword || undefined,
    limit,
    offset: 0,
  });

  const lines: string[] = [
    `# 账本查询（${summary.month}）`,
    `- 月度汇总：收入 ${formatMoney(summary.income)} · 支出 ${formatMoney(summary.expense)} · 结余 ${formatMoney(summary.balance)}`,
    `- 账户余额：${
      accounts.map((a) => `${a.name} ${formatMoney(a.balance, a.currency)}`).join(" | ") || "暂无账户"
    }`,
    `- 可用支出分类：${categories.filter((c) => c.kind === "expense").map((c) => c.name).join("、") || "无"}`,
    `- 可用收入分类：${categories.filter((c) => c.kind === "income").map((c) => c.name).join("、") || "无"}`,
  ];

  if (summary.by_category.length > 0) {
    lines.push("", "## 月度分类构成");
    for (const item of summary.by_category.slice(0, 10)) {
      const base = item.kind === "expense" ? summary.expense : summary.income;
      const pct = base > 0 ? `（${((item.total / base) * 100).toFixed(1)}%）` : "";
      lines.push(
        `- [${item.kind === "expense" ? "支出" : "收入"}] ${item.category_name}：${formatMoney(item.total)}${pct}`,
      );
    }
  }

  if (summary.budgets.length > 0) {
    lines.push("", "## 月度预算进度");
    for (const b of summary.budgets) {
      const pct = b.amount > 0 ? `${((b.spent / b.amount) * 100).toFixed(1)}%` : "--";
      lines.push(`- ${b.category_name}：已花 ${formatMoney(b.spent)} / 预算 ${formatMoney(b.amount)}（${pct}）`);
    }
  }

  lines.push("", `## 流水明细（共 ${txResult.total} 笔，展示前 ${txResult.items.length} 笔）`);
  if (txResult.items.length === 0) {
    lines.push("- 暂无符合条件的流水记录");
  } else {
    for (const tx of txResult.items) {
      const sign = tx.kind === "expense" ? "-" : "+";
      const extra = [tx.merchant, tx.note].filter(Boolean).join(" · ");
      lines.push(
        `- ${ledgerDate(tx.occurred_at)} [${tx.account_name}/${tx.category_name || "未分类"}] ${sign}${formatMoney(tx.amount)}${extra ? ` —— ${extra}` : ""}`,
      );
    }
  }

  return {
    ok: true,
    status: "executed",
    content: lines.join("\n"),
    data: {
      summary,
      categories,
      transactions: txResult.items,
      totalTransactions: txResult.total,
    },
  };
}

async function runMarketQuery(
  input: Record<string, unknown>,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const marketService = createMarketService(db);
  const scope = readStr(input, "scope") || "all";
  const symbolFilter = readStr(input, "symbol", "query", "code").toLowerCase();

  const [overview, indices, alerts] = await Promise.all([
    scope === "alerts"
      ? Promise.resolve(null)
      : marketService.overview({ record: false }).catch(() => null),
    scope === "all" || scope === "indices"
      ? marketService.indices().catch(() => [])
      : Promise.resolve([]),
    scope === "all" || scope === "alerts"
      ? marketService.alerts()
      : Promise.resolve([]),
  ]);

  const lines: string[] = ["# 投研行情终端"];

  if (indices.length > 0 && (scope === "all" || scope === "indices")) {
    lines.push("", "## 核心大盘指数");
    for (const idx of indices) {
      const pct = `${idx.change_pct >= 0 ? "+" : ""}${idx.change_pct.toFixed(2)}%`;
      lines.push(`- ${idx.name}（${idx.code}）：${idx.price || "--"}（${pct}）`);
    }
  }

  if (overview) {
    let items = overview.items;
    if (scope === "holdings") {
      items = items.filter((item) => item.cost !== null && (item.shares ?? 0) > 0);
    }
    if (symbolFilter) {
      items = items.filter(
        (item) =>
          item.code.toLowerCase().includes(symbolFilter) ||
          item.name.toLowerCase().includes(symbolFilter),
      );
    }

    if (overview.totals.length > 0) {
      lines.push("", "## 持仓盈亏汇总");
      for (const t of overview.totals) {
        lines.push(
          `- ${t.currency}：总成本 ${formatMoney(t.cost, t.currency)} · 总市值 ${
            t.value !== null ? formatMoney(t.value, t.currency) : "待估"
          } · 浮动盈亏 ${
            t.profit !== null
              ? `${t.profit >= 0 ? "+" : ""}${formatMoney(t.profit, t.currency)}`
              : "待计"
          }`,
        );
      }
    }

    lines.push("", `## 自选与持仓明细（${items.length} 只）`);
    if (items.length === 0) {
      lines.push("- 暂无匹配的自选标的");
    } else {
      for (const item of items) {
        const pct = `${item.change_pct >= 0 ? "+" : ""}${item.change_pct.toFixed(2)}%`;
        const holding =
          item.shares && item.cost !== null
            ? ` | 持仓 ${item.shares} 份 @ 成本 ${item.cost}，市值 ${
                item.market_value ?? "--"
              }，盈亏 ${item.profit !== null ? `${item.profit >= 0 ? "+" : ""}${item.profit}` : "--"}（${
                item.profit_pct !== null ? `${item.profit_pct >= 0 ? "+" : ""}${item.profit_pct}%` : "--"
              }）`
            : "";
        lines.push(
          `- [${item.market.toUpperCase()}/${item.kind}] ${item.name}（${item.code}）：现价 ${item.price}（${pct}）${holding}`,
        );
      }
    }
  }

  if (scope === "all" || scope === "alerts") {
    lines.push("", `## 涨跌预警规则（${alerts.length} 条）`);
    if (alerts.length === 0) {
      lines.push("- 暂未配置行情预警规则");
    } else {
      for (const a of alerts) {
        lines.push(
          `- [${a.enabled ? "启用" : "停用"}] ${a.name}（${a.code}）：${a.rule} 阈值 ${a.threshold}`,
        );
      }
    }
  }

  return {
    ok: true,
    status: "executed",
    content: lines.join("\n"),
    data: { overview, indices, alerts },
  };
}

async function runLifeTrackerQuery(
  input: Record<string, unknown>,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const domain = readStr(input, "domain");
  const statusFilter = readStr(input, "status");
  const keyword = readStr(input, "keyword", "q").toLowerCase();
  const limit = readIntBounded(input, "limit", 15, 1, 50);

  if (domain === "library") {
    const all = await createLibraryService(db).list();
    const filtered = all.filter((b) => {
      if (statusFilter && b.status !== statusFilter) return false;
      if (
        keyword &&
        !b.title.toLowerCase().includes(keyword) &&
        !b.author.toLowerCase().includes(keyword) &&
        !b.note.toLowerCase().includes(keyword)
      ) {
        return false;
      }
      return true;
    });
    const lines = [
      `# 书架（共 ${all.length} 本，筛选命中 ${filtered.length} 本）`,
      ...filtered.slice(0, limit).map((b) => {
        const prog = b.progress ? ` · 进度 ${Math.round(b.progress.percent)}%` : "";
        const stars = b.rating > 0 ? ` · ${"★".repeat(b.rating)}` : "";
        return `- [${b.status}] 《${b.title}》${b.author ? `（${b.author}）` : ""}${prog}${stars}${
          b.note ? ` —— ${b.note.slice(0, 80)}` : ""
        }`;
      }),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { items: filtered.slice(0, limit), total: all.length } };
  }

  if (domain === "watch") {
    const validStatus = (["want", "watching", "done", "dropped"] as const).includes(
      statusFilter as WatchStatus,
    )
      ? (statusFilter as WatchStatus)
      : undefined;
    const all = await createWatchService(db).list(validStatus);
    const filtered = keyword
      ? all.filter(
          (w) =>
            w.title.toLowerCase().includes(keyword) || w.note.toLowerCase().includes(keyword),
        )
      : all;
    const lines = [
      `# 影视片单（共 ${filtered.length} 部）`,
      ...filtered.slice(0, limit).map((w) => {
        const prog = w.progress ? ` · ${w.progress}` : "";
        const stars = w.rating > 0 ? ` · ${"★".repeat(w.rating)}` : "";
        return `- [${w.kind}/${w.status}] 《${w.title}》${w.year ? `(${w.year})` : ""}${prog}${stars}${
          w.note ? ` —— ${w.note.slice(0, 80)}` : ""
        }`;
      }),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { items: filtered.slice(0, limit), total: filtered.length } };
  }

  if (domain === "games") {
    const all = await createGamesService(db).list(statusFilter || undefined);
    const filtered = keyword
      ? all.filter(
          (g) =>
            g.title.toLowerCase().includes(keyword) ||
            g.platform.toLowerCase().includes(keyword) ||
            g.note.toLowerCase().includes(keyword),
        )
      : all;
    const totalHours = Math.round(all.reduce((sum, g) => sum + g.hours, 0) * 10) / 10;
    const lines = [
      `# 游戏库（共 ${filtered.length} 款，累计游玩 ${totalHours} 小时）`,
      ...filtered.slice(0, limit).map((g) => {
        const stars = g.rating > 0 ? ` · ${"★".repeat(g.rating)}` : "";
        return `- [${g.status}] 《${g.title}》${g.platform ? `（${g.platform}）` : ""} · ${g.hours}h${stars}${
          g.note ? ` —— ${g.note.slice(0, 80)}` : ""
        }`;
      }),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { items: filtered.slice(0, limit), totalHours } };
  }

  if (domain === "bookmarks") {
    const [collections, navCategories] = await Promise.all([
      createCollectionService(db).list(
        { q: keyword || undefined, page: 1, size: limit },
        { includePrivate: true },
      ),
      createBookmarksService(db).list(),
    ]);
    const siteCount = navCategories.reduce((sum, cat) => sum + cat.sites.length, 0);
    const lines = [
      `# 收藏夹与导航（收藏条目 ${collections.total} 条，导航分类 ${navCategories.length} 组/${siteCount} 站）`,
      "",
      "## 收藏条目",
      ...(collections.items.length > 0
        ? collections.items.map(
            (c) =>
              `- [${c.kind}${c.is_public ? "" : "/私密"}] ${c.title}${c.url ? ` (${c.url})` : ""}${
                c.note ? ` —— ${c.note.slice(0, 80)}` : ""
              }`,
          )
        : ["- 暂无收藏条目"]),
      "",
      "## 导航书签站点",
      ...navCategories.slice(0, 8).map(
        (cat) =>
          `- ${cat.name}（${cat.sites.length}）：${cat.sites
            .slice(0, 5)
            .map((s) => s.name)
            .join("、")}`,
      ),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { collections, navCategories } };
  }

  if (domain === "nba") {
    const nbaService = createNbaService(db);
    const teams = await nbaService.teams();
    const games = await nbaService.list({ days: 7, teams });
    const followed = teams.filter((t) => t.follow);
    const lines = [
      `# NBA 赛程与关注球队（关注 ${followed.length} 支球队，近期赛程 ${games.length} 场）`,
      `- 关注球队：${followed.map((t) => `${t.name_zh}(${t.code})`).join("、") || "暂未设置"}`,
      "",
      ...games.slice(0, limit).map((g) => {
        const score =
          g.status === "scheduled" ? "未开赛" : `${g.away_score}-${g.home_score}（${g.detail || g.status}）`;
        return `- ${formatCnTime(g.start_at)} ${g.away_name} @ ${g.home_name}：${score}${
          g.follow ? " ⭐关注" : ""
        }`;
      }),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { followedTeams: followed, games: games.slice(0, limit) } };
  }

  if (domain === "news") {
    const feedService = createFeedService(db);
    const [sources, page] = await Promise.all([
      feedService.sources(),
      feedService.listPage({
        unread: statusFilter === "unread" ? true : undefined,
        starred: statusFilter === "starred" ? true : undefined,
        limit,
      }),
    ]);
    const filtered = keyword
      ? page.items.filter(
          (n) =>
            n.title.toLowerCase().includes(keyword) || n.summary.toLowerCase().includes(keyword),
        )
      : page.items;
    const lines = [
      `# RSS 资讯（订阅源 ${sources.length} 个，符合条件 ${page.total} 条）`,
      ...filtered.map(
        (n) =>
          `- [${n.read ? "已读" : "未读"}${n.starred ? "/星标" : ""}] ${n.title} —— ${n.source_name}（${formatCnTime(
            n.published_at,
          )}）`,
      ),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { sources, items: filtered, total: page.total } };
  }

  if (domain === "podcast") {
    const podcastService = createPodcastService(db);
    const shows = await podcastService.shows();
    const episodeGroups = await Promise.all(
      shows.slice(0, 5).map(async (show) => ({
        show,
        episodes: await podcastService.episodes(show.id, 4),
      })),
    );
    const lines = [`# 播客订阅（共 ${shows.length} 档节目）`];
    for (const { show, episodes } of episodeGroups) {
      lines.push("", `## ${show.title}（共 ${show.episode_count} 期）`);
      for (const ep of episodes) {
        lines.push(`- ${ep.title}${ep.played ? " [已听]" : ""}（${formatCnTime(ep.published_at)}）`);
      }
    }
    return { ok: true, status: "executed", content: lines.join("\n"), data: { shows, episodeGroups } };
  }

  if (domain === "albums") {
    const albumsService = createAlbumsService(db);
    const albums = await albumsService.list();
    const lines = [
      `# 相册列表（共 ${albums.length} 个相册）`,
      ...albums.slice(0, limit).map(
        (a) => `- 《${a.title}》（ID: ${a.id}，${a.photo_count} 张照片）${a.description ? ` —— ${a.description}` : ""}`,
      ),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { albums } };
  }

  if (domain === "visitors") {
    const visitorsService = createVisitorsService(db);
    const analyticsService = createAnalyticsService(db);
    const [total, recent, overview7d] = await Promise.all([
      visitorsService.count(),
      visitorsService.list({ page: 1, size: limit }),
      analyticsService.overview(7),
    ]);
    const lines = [
      `# 访客与流量分析（累计记录 ${total} 条，近 7 日 PV ${overview7d.totals.pv} / UV ${overview7d.totals.uv}）`,
      `- 热门页面：${overview7d.topPages.map((p) => `${p.key}(PV ${p.pv})`).join("、") || "暂无"}`,
      `- 终端设备：${overview7d.devices.map((d) => `${d.key}(${d.pv})`).join("、") || "暂无"}`,
      "",
      "## 最近访问明细",
      ...recent.map((v) => {
        const loc = [v.country, v.region, v.city].filter(Boolean).join("") || "本地/未知地区";
        return `- ${v.created_at.slice(0, 16).replace("T", " ")} | ${v.path || "/"} | ${loc}（${v.device_type || v.os}/${v.browser}）`;
      }),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { total, overview7d, recent } };
  }

  if (domain === "comments") {
    const commentsService = createCommentsService(db);
    const validStatus: ReviewStatus | undefined =
      statusFilter === "approved" || statusFilter === "rejected"
        ? statusFilter
        : undefined;
    const [postComments, chatterComments] = await Promise.all([
      commentsService.listAdminComments({ status: validStatus, page: 1, size: limit }),
      commentsService.listAdminChatterComments({ status: validStatus, page: 1, size: limit }),
    ]);
    const lines = [
      `# 全站评论管理（文章根评论 ${postComments.length} 条，说说根评论 ${chatterComments.length} 条）`,
      "",
      "## 最近文章评论",
      ...(postComments.length > 0
        ? postComments.map(
            (c) =>
              `- [${c.status}] @${c.github_user?.login || "访客"}（文章 #${c.post_id}）：${c.content
                .replace(/\s+/g, " ")
                .slice(0, 100)}`,
          )
        : ["- 暂无文章评论"]),
      "",
      "## 最近说说评论",
      ...(chatterComments.length > 0
        ? chatterComments.map(
            (c) =>
              `- [${c.status}] @${c.github_user?.login || "访客"}（说说 #${c.chatter_id}）：${c.content
                .replace(/\s+/g, " ")
                .slice(0, 100)}`,
          )
        : ["- 暂无说说评论"]),
    ];
    return { ok: true, status: "executed", content: lines.join("\n"), data: { postComments, chatterComments } };
  }

  return {
    ok: false,
    status: "error",
    content: `不支持的 domain「${domain}」，可选：library, watch, games, bookmarks, nba, news, podcast, albums, visitors, comments。`,
  };
}

/* ------------------------------------------------------------------ */
/* 6 个写入工具 —— 第一阶段 Prepare（零写库，签发 proposalToken）        */
/* ------------------------------------------------------------------ */

async function prepareLedgerAddTransaction(
  input: Record<string, unknown>,
  admin: ServerToolActor,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const rawType = readStr(input, "type", "kind");
  const kind: LedgerKind = rawType === "income" ? "income" : "expense";
  if (rawType !== "expense" && rawType !== "income") {
    return { ok: false, status: "error", content: "记账 type 必须为 expense（支出）或 income（收入）。" };
  }

  const rawAmount = readNum(input, "amount");
  if (rawAmount === null || rawAmount < 0.01 || rawAmount > 100_000_000) {
    return { ok: false, status: "error", content: "记账金额（单位：元）必须为大于等于 0.01 的有效数字。" };
  }
  const amount = Math.round(rawAmount * 100) / 100;

  const ledgerService = createLedgerService(db);
  const [accounts, categories] = await Promise.all([
    ledgerService.accounts(),
    ledgerService.categories(),
  ]);

  const accountQuery = readStr(input, "account");
  const matchedAccount =
    (accountQuery ? fuzzyPick(accounts, accountQuery, (a) => a.name) : undefined) ?? accounts[0];

  const categoryQuery = readStr(input, "category");
  const kindCategories = categories.filter((c) => c.kind === kind);
  const matchedCategory =
    (categoryQuery ? fuzzyPick(kindCategories, categoryQuery, (c) => c.name) : undefined) ??
    kindCategories[0] ??
    null;

  const merchant = readStr(input, "merchant").slice(0, 120);
  const note = readStr(input, "note", "description", "remark").slice(0, 500);
  const tags = readStringArray(input, "tags", 10, 20);

  const rawDate = readStr(input, "occurredAt", "date");
  let occurredAt = Date.now();
  if (rawDate) {
    const byYmd = parseLedgerDate(rawDate);
    if (Number.isFinite(byYmd)) {
      occurredAt = byYmd + 12 * 3_600_000;
    } else {
      const parsed = Date.parse(rawDate.replace(" ", "T"));
      if (Number.isFinite(parsed)) occurredAt = parsed;
    }
  }

  const accountLabel = matchedAccount ? matchedAccount.name : "默认现金账户（首次确认自动创建）";
  const categoryLabel = matchedCategory ? matchedCategory.name : "未分类";
  const currency = matchedAccount?.currency ?? "CNY";
  const title = `记一笔${kind === "expense" ? "支出" : "收入"}`;
  const summary = `${kind === "expense" ? "-" : "+"}${formatMoney(amount, currency)} · ${categoryLabel}（${accountLabel}）`;

  const fields: ServerToolProposalField[] = [
    { label: "收支类型", value: kind === "expense" ? "支出" : "收入" },
    { label: "金额", value: formatMoney(amount, currency) },
    { label: "账户", value: accountLabel },
    { label: "分类", value: categoryLabel },
    { label: "日期", value: ledgerDate(occurredAt) },
  ];
  if (merchant) fields.push({ label: "商户", value: merchant });
  if (note) fields.push({ label: "备注", value: note });
  if (tags.length > 0) fields.push({ label: "标签", value: tags.join("、") });

  return buildPendingConfirm(admin.id, "ledger_add_transaction", title, summary, fields, {
    accountId: matchedAccount?.id ?? null,
    categoryId: matchedCategory?.id ?? null,
    kind,
    amount,
    occurredAt,
    merchant,
    note,
    tags,
  });
}

async function prepareMomentPublish(
  input: Record<string, unknown>,
  admin: ServerToolActor,
): Promise<ServerToolResponse> {
  const content =
    typeof input.content === "string" ? input.content.trim().slice(0, 10_000) : "";
  if (!content) {
    return { ok: false, status: "error", content: "说说 content 不能为空。" };
  }
  const mood = readStr(input, "mood").slice(0, 100);
  const images = readStringArray(input, "images", 20, 1000).filter(
    (u) => /^https?:\/\//i.test(u) || u.startsWith("/uploads/"),
  );
  const status = input.status === "draft" ? "draft" : "published";

  const preview = content.replace(/\s+/g, " ").slice(0, 64);
  const title = status === "published" ? "发布说说动态" : "保存说说草稿";
  const fields: ServerToolProposalField[] = [
    { label: "发布状态", value: status === "published" ? "公开展示（已发布）" : "草稿" },
    { label: "内容预览", value: content.length > 160 ? `${content.slice(0, 160)}…` : content },
  ];
  if (mood) fields.push({ label: "心情", value: mood });
  if (images.length > 0) fields.push({ label: "配图数量", value: `${images.length} 张` });

  return buildPendingConfirm(
    admin.id,
    "moment_publish",
    title,
    preview.length < content.length ? `${preview}…` : preview,
    fields,
    { content, mood, images, status },
  );
}

async function preparePostSaveDraft(
  input: Record<string, unknown>,
  admin: ServerToolActor,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const title = readStr(input, "title").slice(0, 200);
  const content = typeof input.content === "string" ? input.content : "";
  if (!title) {
    return { ok: false, status: "error", content: "文章草稿 title 不能为空。" };
  }
  if (!content.trim()) {
    return { ok: false, status: "error", content: "文章草稿 content 正文不能为空。" };
  }

  const postsService = createPostsService(db);
  const categoriesService = createCategoriesService(db);

  const postIdRaw = readNum(input, "postId", "id");
  let targetPostId: number | null =
    postIdRaw !== null && Number.isInteger(postIdRaw) && postIdRaw > 0 ? postIdRaw : null;

  let slug = slugifyTitle(title, readStr(input, "slug"));
  if (targetPostId === null) {
    try {
      const existingBySlug = await postsService.getBySlug(slug, { publishedOnly: false });
      if (existingBySlug.status === "draft") {
        targetPostId = existingBySlug.id;
      } else {
        slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
      }
    } catch {
      // slug 尚不存在，可直接使用
    }
  }

  const categories = await categoriesService.list();
  const categoryQuery = readStr(input, "category");
  const matchedCat = categoryQuery
    ? categories.find(
        (c) =>
          c.name.toLowerCase() === categoryQuery.toLowerCase() ||
          c.slug.toLowerCase() === categoryQuery.toLowerCase(),
      ) ?? fuzzyPick(categories, categoryQuery, (c) => c.name)
    : undefined;

  const description = readStr(input, "description", "summary").slice(0, 5000);
  const tags = readStringArray(input, "tags", 20, 50);

  const cardTitle = targetPostId ? "更新博客草稿" : "创建博客草稿";
  const summary = `《${title}》（/${slug} · ${content.length} 字）`;
  const fields: ServerToolProposalField[] = [
    { label: "操作模式", value: targetPostId ? `更新草稿（#${targetPostId}）` : "新建草稿（draft）" },
    { label: "标题", value: title },
    { label: "Slug", value: slug },
    { label: "分类", value: matchedCat ? matchedCat.name : "未分类" },
    { label: "正文字数", value: `${content.length} 字` },
  ];
  if (tags.length > 0) fields.push({ label: "标签", value: tags.join("、") });
  if (description) {
    fields.push({
      label: "摘要",
      value: description.length > 100 ? `${description.slice(0, 100)}…` : description,
    });
  }

  return buildPendingConfirm(admin.id, "post_save_draft", cardTitle, summary, fields, {
    postId: targetPostId,
    title,
    slug,
    description,
    content,
    categoryId: matchedCat?.id ?? null,
    tags,
  });
}

async function prepareBookmarkAdd(
  input: Record<string, unknown>,
  admin: ServerToolActor,
): Promise<ServerToolResponse> {
  const title = readStr(input, "title").slice(0, 200);
  if (!title) {
    return { ok: false, status: "error", content: "收藏条目标题 title 不能为空。" };
  }
  const rawKind = readStr(input, "kind") || "link";
  const parsedKind = collectionKind.safeParse(rawKind);
  const kind: CollectionKind = parsedKind.success ? parsedKind.data : "link";

  const url = readStr(input, "url").slice(0, 1000);
  if (url && !/^https?:\/\//i.test(url)) {
    return { ok: false, status: "error", content: "收藏链接 url 必须以 http:// 或 https:// 开头。" };
  }
  const summaryText = readStr(input, "summary", "note", "description").slice(0, 2000);
  const author = readStr(input, "author").slice(0, 100);
  const tags = readStringArray(input, "tags", 20, 30);
  const isPublic = input.isPublic !== false && input.is_public !== false;

  const fields: ServerToolProposalField[] = [
    { label: "标题", value: title },
    { label: "类型", value: kind },
    { label: "可见性", value: isPublic ? "公开" : "仅站长可见" },
  ];
  if (url) fields.push({ label: "链接", value: url });
  if (author) fields.push({ label: "作者/来源", value: author });
  if (summaryText) {
    fields.push({
      label: "摘要备注",
      value: summaryText.length > 120 ? `${summaryText.slice(0, 120)}…` : summaryText,
    });
  }
  if (tags.length > 0) fields.push({ label: "标签", value: tags.join("、") });

  return buildPendingConfirm(
    admin.id,
    "bookmark_add",
    "新增收藏条目",
    `${title}${url ? ` · ${url.slice(0, 48)}` : ""}`,
    fields,
    {
      kind,
      title,
      url,
      author,
      note: summaryText,
      tags,
      isPublic,
    },
  );
}

async function prepareLifeTrackerUpdate(
  input: Record<string, unknown>,
  admin: ServerToolActor,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const domain = readStr(input, "domain");
  const title = readStr(input, "title").slice(0, 200);
  if (!title) {
    return { ok: false, status: "error", content: "条目标题 title 不能为空。" };
  }
  const explicitId = readNum(input, "id");
  const ratingRaw = readNum(input, "rating");
  const rating =
    ratingRaw !== null ? Math.min(5, Math.max(0, Math.round(ratingRaw))) : undefined;
  const noteInput =
    typeof input.note === "string"
      ? input.note.trim().slice(0, 1500)
      : typeof input.comment === "string"
        ? input.comment.trim().slice(0, 1500)
        : undefined;

  if (domain === "library") {
    const libraryService = createLibraryService(db);
    const allBooks = await libraryService.list();
    const existing =
      (explicitId !== null ? allBooks.find((b) => b.id === Math.round(explicitId)) : undefined) ??
      allBooks.find((b) => b.title.toLowerCase() === title.toLowerCase()) ??
      fuzzyPick(allBooks, title, (b) => b.title);

    const rawStatus = readStr(input, "status");
    const parsedStatus = bookStatus.safeParse(rawStatus);
    const status: BookStatus = parsedStatus.success
      ? parsedStatus.data
      : (existing?.status ?? "reading");

    const rawProg = readStr(input, "progress", "percent").replace(/%$/, "");
    const progNum = rawProg ? Number(rawProg) : NaN;
    const progressPercent =
      Number.isFinite(progNum) && progNum >= 0 && progNum <= 100
        ? Math.round(progNum * 10) / 10
        : undefined;

    const author = readStr(input, "author") || existing?.author || "";
    const category = readStr(input, "category") || existing?.category || "";
    const finalRating = rating ?? existing?.rating ?? 0;
    const finalNote = noteInput ?? existing?.note ?? "";
    const rawCover = readStr(input, "cover") || existing?.cover || "";
    const cover = rawCover && isSafeCoverUrl(rawCover) ? rawCover : "";

    const fields: ServerToolProposalField[] = [
      { label: "模块", value: "书架（library）" },
      { label: "操作", value: existing ? `更新已有书籍（#${existing.id}）` : "新建书架条目" },
      { label: "书名", value: existing?.title ?? title },
      { label: "阅读状态", value: status },
    ];
    if (progressPercent !== undefined) fields.push({ label: "阅读进度", value: `${progressPercent}%` });
    if (finalRating > 0) fields.push({ label: "评分", value: `${finalRating} / 5` });
    if (finalNote) fields.push({ label: "读书短评", value: finalNote.slice(0, 120) });

    return buildPendingConfirm(
      admin.id,
      "life_tracker_update",
      existing ? "更新书架阅读记录" : "添加书籍到书架",
      `《${existing?.title ?? title}》 · ${status}${progressPercent !== undefined ? ` (${progressPercent}%)` : ""}`,
      fields,
      {
        domain: "library",
        existingId: existing?.id ?? null,
        title: existing?.title ?? title,
        author,
        category,
        status,
        rating: finalRating,
        note: finalNote,
        cover,
        progressPercent: progressPercent ?? null,
      },
    );
  }

  if (domain === "watch") {
    const watchService = createWatchService(db);
    const allWatches = await watchService.list();
    const existing =
      (explicitId !== null ? allWatches.find((w) => w.id === Math.round(explicitId)) : undefined) ??
      allWatches.find((w) => w.title.toLowerCase() === title.toLowerCase()) ??
      fuzzyPick(allWatches, title, (w) => w.title);

    const rawKind = readStr(input, "kind");
    const parsedKind = watchKind.safeParse(rawKind);
    const kind = parsedKind.success ? parsedKind.data : (existing?.kind ?? "movie");

    const rawStatus = readStr(input, "status");
    const parsedStatus = watchStatus.safeParse(rawStatus);
    const status: WatchStatus = parsedStatus.success
      ? parsedStatus.data
      : (existing?.status ?? "watching");

    const yearNum = readNum(input, "year");
    const year =
      yearNum !== null && yearNum >= 1888 && yearNum <= 2100
        ? Math.round(yearNum)
        : (existing?.year ?? null);
    const progress = (readStr(input, "progress") || existing?.progress || "").slice(0, 20);
    const finalRating = rating ?? existing?.rating ?? 0;
    const finalNote = (noteInput ?? existing?.note ?? "").slice(0, 1000);

    const fields: ServerToolProposalField[] = [
      { label: "模块", value: "追剧片单（watch）" },
      { label: "操作", value: existing ? `更新已有片单（#${existing.id}）` : "新增影视条目" },
      { label: "片名", value: existing?.title ?? title },
      { label: "类型 / 状态", value: `${kind} / ${status}` },
    ];
    if (progress) fields.push({ label: "观看进度", value: progress });
    if (finalRating > 0) fields.push({ label: "评分", value: `${finalRating} / 5` });
    if (finalNote) fields.push({ label: "观影短评", value: finalNote.slice(0, 120) });

    return buildPendingConfirm(
      admin.id,
      "life_tracker_update",
      existing ? "更新影视观看记录" : "新增影视片单",
      `《${existing?.title ?? title}》 · ${status}${progress ? ` (${progress})` : ""}`,
      fields,
      {
        domain: "watch",
        existingId: existing?.id ?? null,
        kind,
        title: existing?.title ?? title,
        year,
        poster: existing?.poster ?? "",
        overview: existing?.overview ?? "",
        status,
        rating: finalRating,
        note: finalNote,
        progress,
      },
    );
  }

  if (domain === "games") {
    const gamesService = createGamesService(db);
    const allGames = await gamesService.list();
    const existing =
      (explicitId !== null ? allGames.find((g) => g.id === Math.round(explicitId)) : undefined) ??
      allGames.find((g) => g.title.toLowerCase() === title.toLowerCase()) ??
      fuzzyPick(allGames, title, (g) => g.title);

    const rawStatus = readStr(input, "status");
    const parsedStatus = gameStatus.safeParse(rawStatus);
    const status: GameStatus = parsedStatus.success
      ? parsedStatus.data
      : (existing?.status ?? "playing");

    const hoursRaw =
      readNum(input, "hours") ??
      (() => {
        const prog = readStr(input, "progress").replace(/h(ours?)?|小时/gi, "");
        const n = prog ? Number(prog) : NaN;
        return Number.isFinite(n) ? n : null;
      })();
    const hours =
      hoursRaw !== null && hoursRaw >= 0
        ? Math.min(100_000, Math.round(hoursRaw * 10) / 10)
        : (existing?.hours ?? 0);

    const platform = (readStr(input, "platform") || existing?.platform || "").slice(0, 60);
    const finalRating = rating ?? existing?.rating ?? 0;
    const finalNote = (noteInput ?? existing?.note ?? "").slice(0, 1000);

    const fields: ServerToolProposalField[] = [
      { label: "模块", value: "游戏库（games）" },
      { label: "操作", value: existing ? `更新已有游戏（#${existing.id}）` : "新增游戏记录" },
      { label: "游戏名", value: existing?.title ?? title },
      { label: "状态 / 时长", value: `${status} · ${hours} 小时` },
    ];
    if (platform) fields.push({ label: "平台", value: platform });
    if (finalRating > 0) fields.push({ label: "评分", value: `${finalRating} / 5` });
    if (finalNote) fields.push({ label: "游玩短评", value: finalNote.slice(0, 120) });

    return buildPendingConfirm(
      admin.id,
      "life_tracker_update",
      existing ? "更新游戏库记录" : "添加游戏到游戏库",
      `《${existing?.title ?? title}》 · ${status} (${hours}h)`,
      fields,
      {
        domain: "games",
        existingId: existing?.id ?? null,
        title: existing?.title ?? title,
        platform,
        cover: existing?.cover ?? "",
        status,
        hours,
        rating: finalRating,
        note: finalNote,
      },
    );
  }

  return {
    ok: false,
    status: "error",
    content: "life_tracker_update 的 domain 仅支持 library（书架）、watch（影视）、games（游戏）。",
  };
}

async function prepareSendFeishuNotification(
  input: Record<string, unknown>,
  admin: ServerToolActor,
  db: AppDatabase,
): Promise<ServerToolResponse> {
  const title = readStr(input, "title").slice(0, 200);
  const body = readStr(input, "body", "content", "message").slice(0, 4000);
  if (!title) {
    return { ok: false, status: "error", content: "通知标题 title 不能为空。" };
  }
  if (!body) {
    return { ok: false, status: "error", content: "通知正文 body 不能为空。" };
  }

  const rawLevel = readStr(input, "level");
  const level: NotificationLevel = (NOTIFICATION_LEVELS as readonly string[]).includes(rawLevel)
    ? (rawLevel as NotificationLevel)
    : "info";

  const requestedChannels = readStringArray(input, "channels", 4, 20).filter(
    (c): c is ChannelType => (CHANNEL_TYPES as readonly string[]).includes(c),
  );

  const notifyService = createNotificationsService(db);
  const state = await notifyService.getState();
  const readyChannels = state.channels
    .filter((c) => c.enabled && c.configured)
    .map((c) => c.type);

  const resolvedChannels: ChannelType[] =
    requestedChannels.length > 0
      ? requestedChannels
      : readyChannels.includes("feishu")
        ? ["feishu"]
        : readyChannels.length > 0
          ? readyChannels
          : ["feishu"];

  const link = readStr(input, "link").slice(0, 500);
  const readyStatus = resolvedChannels
    .map((ch) => {
      const found = state.channels.find((c) => c.type === ch);
      return `${found?.label ?? ch}${found?.enabled && found?.configured ? "" : "（后台尚未启用配置）"}`;
    })
    .join("、");

  const fields: ServerToolProposalField[] = [
    { label: "通知标题", value: title },
    { label: "目标渠道", value: readyStatus },
    { label: "级别", value: level },
    { label: "内容摘要", value: body.length > 160 ? `${body.slice(0, 160)}…` : body },
  ];
  if (link) fields.push({ label: "跳转链接", value: link });

  return buildPendingConfirm(
    admin.id,
    "send_feishu_notification",
    "发送飞书/渠道通知",
    `${title} → ${resolvedChannels.join(", ")}`,
    fields,
    {
      title,
      body,
      level,
      channels: resolvedChannels,
      link: link || undefined,
    },
  );
}

/* ------------------------------------------------------------------ */
/* 统一执行入口 & 第二阶段 Confirm 真正落库                             */
/* ------------------------------------------------------------------ */

export async function executeServerTool(
  call: ExecuteServerToolInput,
  admin: ServerToolActor,
  db: AppDatabase = getDb(),
): Promise<ServerToolResponse> {
  const name = (call.name || "").trim();
  const input = asRecord(call.input);

  try {
    switch (name) {
      case "site_overview":
        return await runSiteOverview(input, db);
      case "site_search":
        return await runSiteSearch(input, db);
      case "ledger_query":
        return await runLedgerQuery(input, db);
      case "market_query":
        return await runMarketQuery(input, db);
      case "life_tracker_query":
        return await runLifeTrackerQuery(input, db);
      case "ledger_add_transaction":
        return await prepareLedgerAddTransaction(input, admin, db);
      case "moment_publish":
        return await prepareMomentPublish(input, admin);
      case "post_save_draft":
        return await preparePostSaveDraft(input, admin, db);
      case "bookmark_add":
        return await prepareBookmarkAdd(input, admin);
      case "life_tracker_update":
        return await prepareLifeTrackerUpdate(input, admin, db);
      case "send_feishu_notification":
        return await prepareSendFeishuNotification(input, admin, db);
      default:
        return {
          ok: false,
          status: "error",
          content: `未知的全站工具「${name}」。可用工具：${SERVER_TOOL_SCHEMAS.map((s) => s.name).join(", ")}`,
        };
    }
  } catch (error) {
    return {
      ok: false,
      status: "error",
      content: `执行工具「${name}」失败：${error instanceof Error ? error.message : "未知异常"}`,
    };
  }
}

export async function confirmServerTool(
  proposalToken: string,
  admin: ServerToolActor,
  db: AppDatabase = getDb(),
): Promise<ServerToolResponse> {
  const verified = verifyProposalToken(proposalToken, admin.id);
  if (!verified.ok) {
    return { ok: false, status: "error", content: verified.reason };
  }

  const { payload } = verified;
  const args = asRecord(payload.resolvedArgs);
  const now = Date.now();
  pruneConsumedTokens(now);
  consumedTokens.set(payload.nonce, payload.exp);

  try {
    switch (payload.tool) {
      case "ledger_add_transaction": {
        const ledgerService = createLedgerService(db);
        let accountId = typeof args.accountId === "number" ? args.accountId : null;
        if (accountId === null) {
          const existingAccounts = await ledgerService.accounts();
          if (existingAccounts.length > 0) {
            accountId = existingAccounts[0].id;
          } else {
            const createdAcc = await ledgerService.createAccount({
              name: "现金",
              kind: "cash",
              initial_balance: 0,
              currency: "CNY",
              sort: 10,
            });
            accountId = createdAcc.id;
          }
        }
        const created = await ledgerService.createTransaction({
          account_id: accountId,
          category_id: typeof args.categoryId === "number" ? args.categoryId : null,
          kind: args.kind === "income" ? "income" : "expense",
          amount: Number(args.amount),
          occurred_at: Number(args.occurredAt) || Date.now(),
          merchant: typeof args.merchant === "string" ? args.merchant : "",
          note: typeof args.note === "string" ? args.note : "",
          tags: Array.isArray(args.tags)
            ? args.tags.filter((t): t is string => typeof t === "string")
            : [],
        });
        safeRevalidatePath("/ledger");
        return {
          ok: true,
          status: "confirmed",
          content: `已成功执行：记一笔${created.kind === "expense" ? "支出" : "收入"} ¥${created.amount.toFixed(2)}（${created.account_name}${created.category_name ? ` / ${created.category_name}` : ""}，流水 #${created.id}）`,
          data: created,
        };
      }

      case "moment_publish": {
        const chattersService = createChattersService(db);
        const created = await chattersService.create({
          content: String(args.content ?? ""),
          mood: typeof args.mood === "string" ? args.mood : "",
          images: Array.isArray(args.images)
            ? args.images.filter((u): u is string => typeof u === "string")
            : [],
          status: args.status === "draft" ? "draft" : "published",
        });
        revalidateChatters();
        return {
          ok: true,
          status: "confirmed",
          content: `已成功执行：说说 #${created.id} 已${created.status === "published" ? "发布上线" : "存为草稿"}`,
          data: created,
        };
      }

      case "post_save_draft": {
        const postsService = createPostsService(db);
        const postId = typeof args.postId === "number" ? args.postId : null;
        const title = String(args.title ?? "");
        const slug = String(args.slug ?? "");
        const description = typeof args.description === "string" ? args.description : "";
        const content = String(args.content ?? "");
        const categoryId = typeof args.categoryId === "number" ? args.categoryId : null;
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((t): t is string => typeof t === "string")
          : [];

        const saved =
          postId !== null
            ? await postsService.update(postId, {
                title,
                slug,
                description,
                content,
                category_id: categoryId,
                tags,
                status: "draft",
              })
            : await postsService.create({
                title,
                slug,
                description,
                content,
                cover: "",
                category_id: categoryId,
                tags,
                status: "draft",
                is_pinned: false,
              });

        revalidatePosts();
        revalidateTaxonomy();
        return {
          ok: true,
          status: "confirmed",
          content: `已成功执行：博客草稿《${saved.title}》（#${saved.id}，slug: ${saved.slug}）已保存`,
          data: saved,
        };
      }

      case "bookmark_add": {
        const collectionService = createCollectionService(db);
        const created = await collectionService.create({
          kind: (args.kind as CollectionKind) || "link",
          title: String(args.title ?? ""),
          url: typeof args.url === "string" ? args.url : "",
          cover: "",
          author: typeof args.author === "string" ? args.author : "",
          category_id: null,
          tags: Array.isArray(args.tags)
            ? args.tags.filter((t): t is string => typeof t === "string")
            : [],
          rating: 0,
          status: "saved",
          note: typeof args.note === "string" ? args.note : "",
          meta: {},
          is_public: args.isPublic !== false,
          sort: 0,
        });
        revalidateBookmarks();
        return {
          ok: true,
          status: "confirmed",
          content: `已成功执行：收藏条目「${created.title}」（#${created.id}）已加入收藏夹`,
          data: created,
        };
      }

      case "life_tracker_update": {
        const domain = String(args.domain ?? "");
        const existingId = typeof args.existingId === "number" ? args.existingId : null;

        if (domain === "library") {
          const libraryService = createLibraryService(db);
          let bookId = existingId;
          if (bookId !== null) {
            await libraryService.update(bookId, {
              title: String(args.title ?? ""),
              author: String(args.author ?? ""),
              category: String(args.category ?? ""),
              status: String(args.status ?? "reading"),
              rating: Number(args.rating ?? 0),
              note: String(args.note ?? ""),
              cover: String(args.cover ?? ""),
            });
          } else {
            const created = await libraryService.create({
              title: String(args.title ?? ""),
              author: String(args.author ?? ""),
              category: String(args.category ?? ""),
              format: "txt",
              fileUrl: "",
              bytes: 0,
              totalUnits: 0,
              cover: String(args.cover ?? ""),
              status: (args.status as BookStatus) || "reading",
              rating: Number(args.rating ?? 0),
              note: String(args.note ?? ""),
            });
            bookId = created.id;
          }
          if (typeof args.progressPercent === "number" && Number.isFinite(args.progressPercent)) {
            const current = await libraryService.get(bookId);
            await libraryService.saveProgress(bookId, {
              unit: current.progress?.unit ?? 0,
              offset: current.progress?.offset ?? 0,
              percent: args.progressPercent,
              location: current.progress?.location ?? "",
            });
          }
          safeRevalidatePath("/library");
          const finalBook = await libraryService.get(bookId);
          return {
            ok: true,
            status: "confirmed",
            content: `已成功执行：书架《${finalBook.title}》状态已更新为 ${finalBook.status}`,
            data: finalBook,
          };
        }

        if (domain === "watch") {
          const watchService = createWatchService(db);
          const payloadWatch = {
            kind: String(args.kind ?? "movie"),
            title: String(args.title ?? ""),
            year: typeof args.year === "number" ? args.year : null,
            poster: String(args.poster ?? ""),
            overview: String(args.overview ?? ""),
            status: String(args.status ?? "watching"),
            rating: Number(args.rating ?? 0),
            note: String(args.note ?? ""),
            progress: String(args.progress ?? ""),
          };
          const res =
            existingId !== null
              ? (await watchService.update(existingId, payloadWatch), { id: existingId })
              : await watchService.create(payloadWatch);
          safeRevalidatePath("/watch");
          return {
            ok: true,
            status: "confirmed",
            content: `已成功执行：影视片单《${payloadWatch.title}》（#${res.id}）已更新为 ${payloadWatch.status}`,
            data: { id: res.id, ...payloadWatch },
          };
        }

        if (domain === "games") {
          const gamesService = createGamesService(db);
          const payloadGame = {
            title: String(args.title ?? ""),
            platform: String(args.platform ?? ""),
            cover: String(args.cover ?? ""),
            status: String(args.status ?? "playing"),
            hours: Number(args.hours ?? 0),
            rating: Number(args.rating ?? 0),
            note: String(args.note ?? ""),
          };
          const res =
            existingId !== null
              ? (await gamesService.update(existingId, payloadGame), { id: existingId })
              : await gamesService.create(payloadGame);
          safeRevalidatePath("/games");
          return {
            ok: true,
            status: "confirmed",
            content: `已成功执行：游戏库《${payloadGame.title}》（#${res.id}）已更新为 ${payloadGame.status}（${payloadGame.hours}h）`,
            data: { id: res.id, ...payloadGame },
          };
        }

        return { ok: false, status: "error", content: `不支持的 domain：${domain}` };
      }

      case "send_feishu_notification": {
        const notifyService = createNotificationsService(db);
        const channels = Array.isArray(args.channels)
          ? args.channels.filter((c): c is ChannelType =>
              (CHANNEL_TYPES as readonly string[]).includes(String(c)),
            )
          : ["feishu" as ChannelType];

        const result = await notifyService.notify({
          eventKey: "manual",
          level: (NOTIFICATION_LEVELS as readonly string[]).includes(String(args.level))
            ? (args.level as NotificationLevel)
            : "info",
          title: String(args.title ?? ""),
          body: String(args.body ?? ""),
          channels,
          force: true,
          fields: [],
          link: typeof args.link === "string" ? args.link : undefined,
        });

        if (!result.sent) {
          // 发送未成功时允许用户排障后重新生成确认卡，返回明确错误说明
          const detail =
            result.outcomes.find((o) => !o.ok)?.error ||
            result.reason ||
            "未配置或未启用对应的推送通道";
          return {
            ok: false,
            status: "error",
            content: `通知发送未成功：${detail}`,
            data: result,
          };
        }

        const okChannels = result.outcomes.filter((o) => o.ok).map((o) => o.channel);
        return {
          ok: true,
          status: "confirmed",
          content: `已成功执行：通知「${String(args.title)}」已推送至 ${okChannels.join(", ")}`,
          data: result,
        };
      }

      default:
        return { ok: false, status: "error", content: `未知的待确认工具：${payload.tool}` };
    }
  } catch (error) {
    consumedTokens.delete(payload.nonce);
    return {
      ok: false,
      status: "error",
      content: `确认写入失败：${error instanceof Error ? error.message : "服务端异常"}`,
    };
  }
}
