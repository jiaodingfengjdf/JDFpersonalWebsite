"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import DOMPurify from "dompurify";
import { marked } from "marked";
import {
  AlertCircle,
  ArrowUp,
  ArrowUpRight,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Loader2,
  Quote,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  Wrench,
  X,
} from "lucide-react";
import { useAIContext, type AIPageContext } from "./AIContextProvider";

/* ------------------------------------------------------------------ */
/* 服务端协议类型与纯函数 SSE 解析器                                     */
/* ------------------------------------------------------------------ */

interface RemoteToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  write?: boolean;
}

export interface ToolProposal {
  proposalToken: string;
  tool: string;
  title: string;
  summary: string;
  fields: Array<{ label: string; value: string }>;
}

interface ToolCallResponse {
  ok?: boolean;
  status?: "executed" | "pending_confirm" | "confirmed";
  content?: string;
  data?: unknown;
  proposal?: ToolProposal;
  error?: { message?: string };
}

interface SseFrame {
  event: string;
  data: string;
}

async function* iterateSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseFrame, void, void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];

  const flush = (): SseFrame | null => {
    if (!eventName && dataLines.length === 0) return null;
    const frame: SseFrame = { event: eventName, data: dataLines.join("\n") };
    eventName = "";
    dataLines = [];
    return frame;
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

      let idx = buffer.indexOf("\n");
      while (idx !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf("\n");

        if (line === "") {
          const frame = flush();
          if (frame) yield frame;
          continue;
        }
        if (line.startsWith(":")) continue;
        if (line.startsWith("event:")) {
          eventName = line.slice(6).trim();
          continue;
        }
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
          continue;
        }
      }
    }
    if (buffer.trim()) {
      const line = buffer.trim();
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    const frame = flush();
    if (frame) yield frame;
  } finally {
    reader.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* 会话与消息模型                                                      */
/* ------------------------------------------------------------------ */

type ApiContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature?: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    };

interface ApiHistoryMessage {
  role: "user" | "assistant";
  content: ApiContentBlock[];
}

interface UIToolExecution {
  id: string;
  name: string;
  input: Record<string, unknown>;
  status:
    | "running"
    | "executed"
    | "pending_confirm"
    | "confirmed"
    | "cancelled"
    | "error";
  content?: string;
  proposal?: ToolProposal;
  confirming?: boolean;
  confirmError?: string;
}

interface UIStepSegment {
  thinking: string;
  text: string;
  toolCalls: UIToolExecution[];
}

interface UIChatTurn {
  id: string;
  userText: string;
  quote?: string;
  pageTitle?: string;
  steps: UIStepSegment[];
  streaming: boolean;
  aborted?: boolean;
  error?: string;
}

interface QuickPromptChip {
  label: string;
  prompt: string;
  mode: "send" | "fill";
}

const MAX_TOOL_STEPS = 5;
const DEFAULT_MODEL = "deepseek-flash";

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function getQuickChips(pageContext: AIPageContext): QuickPromptChip[] {
  const { pageType, path } = pageContext;

  if (pageType === "ledger" || path.startsWith("/ledger")) {
    return [
      { label: "分析本月收支", prompt: "请分析我本月的账本收支结构、主要消费分类占比与结余情况。", mode: "send" },
      { label: "记一笔餐饮支出", prompt: "记一笔餐饮支出：", mode: "fill" },
      { label: "预算执行进度", prompt: "查看我本月的各项分类预算使用进度，有没有超支风险？", mode: "send" },
      { label: "近期大额流水", prompt: "帮我盘点本月金额最高的几笔支出流水。", mode: "send" },
    ];
  }

  if (pageType === "market" || path.startsWith("/market")) {
    return [
      {
        label: "解读当前标的与持仓盈亏",
        prompt: "请结合当前选中的行情标的与我的持仓数据，解读今日走势、估值水平与浮动盈亏情况。",
        mode: "send",
      },
      { label: "自选异动复盘", prompt: "请汇总分析我自选列表中的今日异动标的与整体持仓表现。", mode: "send" },
      { label: "持仓风险敞口", prompt: "评估我当前投资组合的币种分布、仓位集中度与潜在波动风险。", mode: "send" },
    ];
  }

  if (pageType === "post" || path.startsWith("/posts/")) {
    return [
      {
        label: "提炼核心观点",
        prompt: "请提炼当前文章的核心论点、关键论据与结构脉络，用精炼的要点列出。",
        mode: "send",
      },
      {
        label: "生成说说分享文案",
        prompt: "请基于当前文章内容，帮我写 2 条克制有质感的站内「说说」分享短文案。",
        mode: "send",
      },
      {
        label: "延伸思考问题",
        prompt: "围绕这篇文章的主题，提出 3 个值得继续深挖或写作的延伸问题。",
        mode: "send",
      },
    ];
  }

  if (pageType === "admin" || path.startsWith("/admin")) {
    return [
      {
        label: "全站今日运营简报",
        prompt: "请为我生成一份全站今日运营简报：涵盖近期文章动态、说说、账本收支概览与行情持仓重点。",
        mode: "send",
      },
      { label: "润色当前草稿", prompt: "请帮我审阅并润色以下草稿文字，保持克制自然的文风：\n", mode: "fill" },
      { label: "发一条新说说", prompt: "帮我发布一条新说说：", mode: "fill" },
      { label: "盘点近期创作", prompt: "查询并总结我最近发布的文章与动态更新频率。", mode: "send" },
    ];
  }

  if (pageType === "moments" || path.startsWith("/moments")) {
    return [
      { label: "回顾近期动态", prompt: "帮我回顾并总结最近发布的说说动态主题与心情脉络。", mode: "send" },
      { label: "发布今日说说", prompt: "帮我拟定并发布一条说说：", mode: "fill" },
      { label: "全站今日速览", prompt: "请给我一份全站今日速览（收支、行情持仓与近期动态）。", mode: "send" },
    ];
  }

  return [
    {
      label: "全站今日运营简报",
      prompt: "请结合全站工具数据，给我一份今日综合简报（近期创作、账本本月收支、自选持仓盈亏）。",
      mode: "send",
    },
    { label: "分析本月收支", prompt: "查询并分析我本月的个人账本收支概况。", mode: "send" },
    { label: "查看持仓盈亏", prompt: "查看我当前金融行情自选与持仓的整体盈亏表现。", mode: "send" },
    { label: "快速记一笔账", prompt: "帮我记一笔账：", mode: "fill" },
  ];
}

function buildSystemPrompt(pageContext: AIPageContext): string {
  const nowStr = new Date().toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
  });

  const contextPayload: Record<string, unknown> = {
    pageType: pageContext.pageType,
    title: pageContext.title,
    path: pageContext.path,
  };
  if (pageContext.summary) {
    contextPayload.summary = pageContext.summary.slice(0, 1200);
  }
  if (pageContext.selection) {
    contextPayload.selectedQuote = pageContext.selection.slice(0, 2000);
  }
  if (pageContext.meta) {
    contextPayload.meta = pageContext.meta;
  }

  let serializedContext = "";
  try {
    serializedContext = JSON.stringify(contextPayload, null, 2).slice(0, 6500);
  } catch {
    serializedContext = `${pageContext.title} (${pageContext.path})`;
  }

  return [
    "你是站长专属的「私人 AI 副驾（Copilot）」，已深度接入个人网站全站数据与管理工具。",
    `当前北京时间：${nowStr}。`,
    "核心准则：",
    "1. 默认使用简体中文，语气克制、清晰、专业，先给结论再给关键依据，善用简洁的 Markdown 列表或表格。",
    "2. 涉及账本流水、预算、行情报价、持仓盈亏、文章检索、说说动态、书签、阅读进度等真实数据时，优先调用提供的 tools 获取准确数据，严禁凭空编造数字。",
    "3. 调用写入类工具（如新增记账、发布说说等）返回 status=\"pending_confirm\" 时，界面已自动渲染「待确认写入卡片」；此时请勿重复调用该写入工具，只需简短提示站长核对卡片信息并点击「确认执行」。",
    "4. 若当前上下文包含 selectedQuote（站长划词选中的片段），请优先围绕该片段结合所在页面语境作答。",
    "",
    "【当前所在页面实时上下文】",
    serializedContext,
  ].join("\n");
}

function formatToolLabel(name: string): string {
  const map: Record<string, string> = {
    ledger_summary: "读取账本收支汇总",
    ledger_transactions: "查询账本流水明细",
    ledger_add_transaction: "准备新增记账提案",
    market_overview: "读取行情与持仓总览",
    market_quote: "查询证券实时盘口",
    posts_search: "检索站内文章",
    posts_recent: "读取近期文章列表",
    moments_list: "读取说说动态",
    moments_create: "准备发布说说提案",
    moments_publish: "准备发布说说提案",
    site_overview: "获取全站运营概览",
  };
  return map[name] || `调用工具 ${name}`;
}

/* ------------------------------------------------------------------ */
/* 安全 Markdown 渲染组件（作用域隔离，不污染全局 CSS）                  */
/* ------------------------------------------------------------------ */

function CopilotMarkdown({ content }: { content: string }) {
  const sanitizedHtml = useMemo(() => {
    if (!content.trim()) return "";
    try {
      const rawHtml = marked.parse(content, {
        async: false,
        gfm: true,
        breaks: true,
      }) as string;
      return DOMPurify.sanitize(rawHtml, {
        USE_PROFILES: { html: true },
      });
    } catch {
      return DOMPurify.sanitize(content);
    }
  }, [content]);

  if (!sanitizedHtml) return null;

  return (
    <div
      className="copilot-md text-[13.5px] leading-relaxed text-slate-800 dark:text-slate-100 [&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-4.5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-4.5 [&_li]:my-0.5 [&_strong]:font-semibold [&_strong]:text-slate-900 dark:[&_strong]:text-white [&_h1]:mt-3 [&_h1]:mb-1.5 [&_h1]:text-base [&_h1]:font-bold [&_h2]:mt-2.5 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-bold [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-[13.5px] [&_h3]:font-semibold [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-sky-500/60 [&_blockquote]:pl-3 [&_blockquote]:text-slate-600 dark:[&_blockquote]:text-slate-300 [&_code]:rounded [&_code]:bg-slate-200/70 [&_code]:px-1.2 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] dark:[&_code]:bg-slate-800 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-slate-900 [&_pre]:p-3 [&_pre]:text-slate-100 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_a]:text-sky-600 [&_a]:underline dark:[&_a]:text-sky-400 [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_th]:border [&_th]:border-slate-200/80 [&_th]:bg-slate-100/80 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left dark:[&_th]:border-white/10 dark:[&_th]:bg-slate-800/80 [&_td]:border [&_td]:border-slate-200/80 [&_td]:px-2 [&_td]:py-1 dark:[&_td]:border-white/10"
      dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
    />
  );
}

/* ------------------------------------------------------------------ */
/* 思考折叠块与工具执行/确认卡片                                        */
/* ------------------------------------------------------------------ */

function ThinkingAccordion({
  thinking,
  active,
}: {
  thinking: string;
  active: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  if (!thinking) return null;

  return (
    <div className="mb-2 rounded-xl border border-slate-200/70 bg-slate-50/70 px-3 py-2 text-xs dark:border-white/10 dark:bg-slate-800/50">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 text-left text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Brain className={`h-3.5 w-3.5 text-sky-500 ${active ? "animate-pulse" : ""}`} />
          <span>{active ? "正在深度思考…" : "已深度思考"}</span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        )}
      </button>
      {(expanded || active) && (
        <p className="mt-1.5 max-h-44 overflow-y-auto whitespace-pre-wrap border-t border-slate-200/60 pt-1.5 text-[11.5px] leading-relaxed text-slate-500 dark:border-white/10 dark:text-slate-400">
          {thinking}
        </p>
      )}
    </div>
  );
}

function ToolExecutionCard({
  toolCall,
  onConfirmProposal,
  onCancelProposal,
}: {
  toolCall: UIToolExecution;
  onConfirmProposal: (toolCallId: string, proposalToken: string) => void;
  onCancelProposal: (toolCallId: string) => void;
}) {
  const [showDetail, setShowDetail] = useState(false);
  const { proposal, status } = toolCall;

  // 待确认 / 已确认 / 已取消 写入提案卡片
  if (
    proposal &&
    (status === "pending_confirm" || status === "confirmed" || status === "cancelled")
  ) {
    return (
      <div className="my-2 overflow-hidden rounded-2xl border border-sky-500/30 bg-white/90 shadow-sm backdrop-blur-md dark:border-sky-400/25 dark:bg-slate-900/90">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 bg-sky-500/8 px-3.5 py-2.5 dark:border-white/10 dark:bg-sky-500/12">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
            <span className="truncate text-xs font-semibold text-slate-800 dark:text-white">
              {proposal.title || "待确认写入操作"}
            </span>
          </div>
          {status === "pending_confirm" && (
            <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
              待确认
            </span>
          )}
          {status === "confirmed" && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              已写入
            </span>
          )}
          {status === "cancelled" && (
            <span className="shrink-0 rounded-full bg-slate-500/15 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
              已取消
            </span>
          )}
        </div>

        <div className="space-y-2.5 px-3.5 py-3 text-xs">
          {proposal.summary && (
            <p className="text-slate-600 dark:text-slate-300">{proposal.summary}</p>
          )}

          {proposal.fields && proposal.fields.length > 0 && (
            <dl className="divide-y divide-slate-200/60 rounded-xl border border-slate-200/70 bg-slate-50/70 px-3 py-1 dark:divide-white/8 dark:border-white/10 dark:bg-slate-800/55">
              {proposal.fields.map((field, idx) => (
                <div
                  key={`${field.label}-${idx}`}
                  className="flex items-baseline justify-between gap-3 py-1.5"
                >
                  <dt className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                    {field.label}
                  </dt>
                  <dd className="text-right font-medium text-slate-800 dark:text-slate-100">
                    {field.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {toolCall.confirmError && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-600 dark:text-rose-300">
              {toolCall.confirmError}
            </p>
          )}

          {status === "confirmed" && toolCall.content && (
            <p className="rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
              {toolCall.content}
            </p>
          )}

          {status === "pending_confirm" && (
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={toolCall.confirming}
                onClick={() => onCancelProposal(toolCall.id)}
                className="rounded-full border border-slate-200/80 px-3 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-50 dark:border-white/15 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={toolCall.confirming}
                onClick={() => onConfirmProposal(toolCall.id, proposal.proposalToken)}
                className="inline-flex items-center gap-1.5 rounded-full bg-sky-600 px-3.5 py-1 text-xs font-medium text-white shadow-xs transition hover:bg-sky-500 disabled:opacity-60 cursor-pointer"
              >
                {toolCall.confirming ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>{toolCall.confirming ? "执行中…" : "确认执行"}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // 常规只读/状态工具执行胶条
  return (
    <div className="my-1.5 rounded-xl border border-slate-200/70 bg-slate-50/80 px-3 py-1.5 text-xs dark:border-white/10 dark:bg-slate-800/55">
      <button
        type="button"
        onClick={() => setShowDetail((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-slate-600 dark:text-slate-300">
          {status === "running" ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-500" />
          ) : status === "error" ? (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
          ) : (
            <Wrench className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <span className="truncate font-medium">{formatToolLabel(toolCall.name)}</span>
        </span>
        <span className="shrink-0 text-[11px] text-slate-400">
          {status === "running" ? "执行中…" : showDetail ? "收起" : "详情"}
        </span>
      </button>
      {showDetail && toolCall.content && (
        <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap rounded-lg bg-white/80 p-2 font-mono text-[11px] text-slate-600 dark:bg-slate-900/80 dark:text-slate-300">
          {toolCall.content}
        </pre>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 主组件：CopilotDrawer                                                */
/* ------------------------------------------------------------------ */

export default function CopilotDrawer() {
  const router = useRouter();
  const {
    isAdmin,
    isOpen,
    pageContext,
    closeCopilot,
    clearSelection,
    pendingIntent,
    consumeIntent,
  } = useAIContext();

  const [thinkingEnabled, setThinkingEnabled] = useState(false);
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<UIChatTurn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [remoteTools, setRemoteTools] = useState<RemoteToolDefinition[]>([]);
  const [toolsLoaded, setToolsLoaded] = useState(false);

  const apiHistoryRef = useRef<ApiHistoryMessage[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pageContextRef = useRef<AIPageContext>(pageContext);

  useEffect(() => {
    pageContextRef.current = pageContext;
  }, [pageContext]);

  // 初次挂载时拉取全站可用工具定义
  useEffect(() => {
    if (!isAdmin || toolsLoaded) return;
    const controller = new AbortController();
    fetch("/api/assistant/proxy/tools", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: unknown) => {
        if (controller.signal.aborted) return;
        const list = (payload as { tools?: RemoteToolDefinition[] } | null)?.tools;
        if (Array.isArray(list)) {
          setRemoteTools(list);
        }
        setToolsLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setToolsLoaded(true);
      });
    return () => controller.abort();
  }, [isAdmin, toolsLoaded]);

  // 滚动到底部
  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      const el = scrollContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
  }, []);

  // Escape 关闭抽屉
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeCopilot();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, closeCopilot]);

  // 打开抽屉时聚焦输入框
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  const stopStreaming = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const clearConversation = useCallback(() => {
    stopStreaming();
    apiHistoryRef.current = [];
    setTurns([]);
    setStreaming(false);
  }, [stopStreaming]);

  const executeToolCall = useCallback(
    async (
      name: string,
      toolInput: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<ToolCallResponse> => {
      const response = await fetch("/api/assistant/proxy/tools", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "call", name, input: toolInput }),
        signal,
      });

      const rawText = await response.text().catch(() => "");
      let parsed: ToolCallResponse = {};
      if (rawText) {
        try {
          parsed = JSON.parse(rawText) as ToolCallResponse;
        } catch {
          parsed = { ok: response.ok, content: rawText };
        }
      }

      if (!response.ok) {
        return {
          ok: false,
          content:
            parsed.error?.message ||
            parsed.content ||
            `工具执行失败（HTTP ${response.status}）`,
        };
      }
      return parsed;
    },
    [],
  );

  const sendPrompt = useCallback(
    async (rawPrompt: string, explicitQuote?: string) => {
      if (!isAdmin) return;
      const trimmed = rawPrompt.trim();
      const currentCtx = pageContextRef.current;
      const activeQuote = (explicitQuote ?? currentCtx.selection ?? "").trim();

      const effectivePrompt =
        trimmed || (activeQuote ? "请结合当前页面上下文，深入解读并分析这段选中内容。" : "");
      if (!effectivePrompt) return;

      // 中断可能仍在运行的上一轮流
      stopStreaming();
      const controller = new AbortController();
      abortRef.current = controller;

      const turnId = makeId("turn");
      const initialStep: UIStepSegment = { thinking: "", text: "", toolCalls: [] };

      setInput("");
      if (activeQuote) {
        clearSelection();
      }
      setStreaming(true);
      setTurns((prev) => [
        ...prev,
        {
          id: turnId,
          userText: effectivePrompt,
          quote: activeQuote || undefined,
          pageTitle: currentCtx.title,
          steps: [initialStep],
          streaming: true,
        },
      ]);
      scrollToBottom();

      // 构造发送给模型的用户消息（若有划词引用则一并注入）
      const composedUserContent = activeQuote
        ? `【引用页面片段】\n> ${activeQuote}\n\n${effectivePrompt}`
        : effectivePrompt;

      apiHistoryRef.current = [
        ...apiHistoryRef.current,
        { role: "user", content: [{ type: "text", text: composedUserContent }] },
      ];

      // 清洗工具 Schema，仅保留标准 Anthropic 字段
      const cleanTools = remoteTools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema,
      }));

      const updateStep = (
        stepIdx: number,
        updater: (prevStep: UIStepSegment) => UIStepSegment,
      ) => {
        setTurns((prev) =>
          prev.map((turn) => {
            if (turn.id !== turnId) return turn;
            const nextSteps = [...turn.steps];
            const existing = nextSteps[stepIdx] ?? {
              thinking: "",
              text: "",
              toolCalls: [],
            };
            nextSteps[stepIdx] = updater(existing);
            return { ...turn, steps: nextSteps };
          }),
        );
      };

      try {
        for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
          if (step > 0) {
            updateStep(step, (s) => s);
          }

          // 组装回传消息（若未开启思考则剔除历史 thinking 块，确保协议兼容）
          const requestMessages = apiHistoryRef.current
            .map((msg) => {
              if (msg.role === "user") return msg;
              const filtered = msg.content.filter((block) => {
                if (block.type === "thinking") {
                  return thinkingEnabled && Boolean(block.thinking || block.signature);
                }
                return true;
              });
              return { role: "assistant" as const, content: filtered };
            })
            .filter((msg) => msg.content.length > 0);

          const res = await fetch("/api/assistant/proxy/messages", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: DEFAULT_MODEL,
              max_tokens: 4096,
              stream: true,
              thinking: { type: thinkingEnabled ? "enabled" : "disabled" },
              system: buildSystemPrompt({
                ...currentCtx,
                selection: activeQuote || currentCtx.selection,
              }),
              tools: cleanTools.length > 0 ? cleanTools : undefined,
              messages: requestMessages,
            }),
            signal: controller.signal,
          });

          if (!res.ok) {
            const errRaw = await res.text().catch(() => "");
            let errMsg = `对话请求失败（HTTP ${res.status}）`;
            if (errRaw) {
              try {
                const parsedErr = JSON.parse(errRaw) as {
                  error?: { message?: string };
                  message?: string;
                };
                errMsg = parsedErr.error?.message || parsedErr.message || errMsg;
              } catch {
                errMsg = errRaw.slice(0, 240);
              }
            }
            throw new Error(errMsg);
          }

          if (!res.body) {
            throw new Error("服务端未返回流式数据");
          }

          type RawStreamBlock =
            | { type: "text"; text: string }
            | { type: "thinking"; thinking: string; signature?: string }
            | {
                type: "tool_use";
                id: string;
                name: string;
                input: Record<string, unknown>;
                partialJson?: string;
              };

          const rawBlocks: RawStreamBlock[] = [];
          let stopReason: string | null = null;
          let streamFinished = false;

          const syncStepUI = () => {
            const thinkingText = rawBlocks
              .filter((b): b is Extract<RawStreamBlock, { type: "thinking" }> => b?.type === "thinking")
              .map((b) => b.thinking)
              .join("\n");
            const answerText = rawBlocks
              .filter((b): b is Extract<RawStreamBlock, { type: "text" }> => b?.type === "text")
              .map((b) => b.text)
              .join("");
            const streamingTools: UIToolExecution[] = rawBlocks
              .filter((b): b is Extract<RawStreamBlock, { type: "tool_use" }> => b?.type === "tool_use")
              .map((b) => ({
                id: b.id,
                name: b.name,
                input: b.input ?? {},
                status: "running",
              }));

            updateStep(step, (prevStep) => ({
              thinking: thinkingText,
              text: answerText,
              toolCalls: streamingTools.map((st) => {
                const prevMatch = prevStep.toolCalls.find((p) => p.id === st.id);
                return prevMatch ? { ...prevMatch, input: st.input } : st;
              }),
            }));
            scrollToBottom();
          };

          for await (const frame of iterateSse(res.body)) {
            if (!frame.data) continue;
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(frame.data) as Record<string, unknown>;
            } catch {
              continue;
            }

            if (!("type" in parsed) && parsed.error) {
              const maybeMsg = (parsed.error as { message?: string }).message;
              throw new Error(maybeMsg || "流式生成出错");
            }

            const eventType = String(parsed.type ?? "");
            if (eventType === "message_start") {
              const msg = parsed.message as { content?: RawStreamBlock[] } | undefined;
              if (Array.isArray(msg?.content)) {
                msg.content.forEach((b, idx) => {
                  rawBlocks[idx] = structuredClone(b);
                });
                syncStepUI();
              }
            } else if (eventType === "content_block_start") {
              const idx = Number(parsed.index ?? 0);
              const block = parsed.content_block as RawStreamBlock | undefined;
              if (block) {
                rawBlocks[idx] = structuredClone(block);
                syncStepUI();
              }
            } else if (eventType === "content_block_delta") {
              const idx = Number(parsed.index ?? 0);
              const delta = parsed.delta as Record<string, unknown> | undefined;
              const target = rawBlocks[idx];
              if (target && delta) {
                const dType = String(delta.type ?? "");
                if (dType === "text_delta" && target.type === "text") {
                  target.text += String(delta.text ?? "");
                } else if (dType === "thinking_delta" && target.type === "thinking") {
                  target.thinking += String(delta.thinking ?? "");
                } else if (dType === "signature_delta" && target.type === "thinking") {
                  target.signature = String(delta.signature ?? "");
                } else if (dType === "input_json_delta" && target.type === "tool_use") {
                  const nextJson = (target.partialJson ?? "") + String(delta.partial_json ?? "");
                  target.partialJson = nextJson;
                  try {
                    const parsedInput = JSON.parse(nextJson) as unknown;
                    if (parsedInput && typeof parsedInput === "object") {
                      target.input = parsedInput as Record<string, unknown>;
                    }
                  } catch {
                    // 等待后续 JSON 分片
                  }
                }
                syncStepUI();
              }
            } else if (eventType === "message_delta") {
              const delta = parsed.delta as { stop_reason?: string | null } | undefined;
              if (delta?.stop_reason !== undefined) {
                stopReason = delta.stop_reason;
              }
            } else if (eventType === "message_stop") {
              streamFinished = true;
              break;
            } else if (eventType === "error") {
              const errObj = parsed.error as { message?: string } | undefined;
              throw new Error(errObj?.message || "模型流式响应异常");
            }

            if (streamFinished) break;
          }

          // 将本轮 assistant 内容块记入历史（剔除 partialJson 临时字段）
          const assistantBlocksForHistory: ApiContentBlock[] = rawBlocks
            .filter(Boolean)
            .map((b): ApiContentBlock => {
              if (b.type === "tool_use") {
                return {
                  type: "tool_use",
                  id: b.id,
                  name: b.name,
                  input: b.input ?? {},
                };
              }
              if (b.type === "thinking") {
                return {
                  type: "thinking",
                  thinking: b.thinking,
                  ...(b.signature ? { signature: b.signature } : {}),
                };
              }
              return { type: "text", text: b.text };
            });

          if (assistantBlocksForHistory.length > 0) {
            apiHistoryRef.current = [
              ...apiHistoryRef.current,
              { role: "assistant", content: assistantBlocksForHistory },
            ];
          }

          const toolUseBlocks = rawBlocks.filter(
            (b): b is Extract<RawStreamBlock, { type: "tool_use" }> =>
              b?.type === "tool_use",
          );

          if (stopReason !== "tool_use" || toolUseBlocks.length === 0) {
            break;
          }

          // 顺序执行本轮全部客户端工具调用，并更新卡片状态
          const toolResults: ApiContentBlock[] = [];
          for (const call of toolUseBlocks) {
            const outcome = await executeToolCall(
              call.name,
              call.input ?? {},
              controller.signal,
            );

            const isPendingConfirm =
              outcome.status === "pending_confirm" && Boolean(outcome.proposal);
            const isOk = outcome.ok !== false;

            const uiStatus: UIToolExecution["status"] = isPendingConfirm
              ? "pending_confirm"
              : isOk
                ? "executed"
                : "error";

            const displayContent =
              outcome.content ||
              (outcome.data !== undefined ? JSON.stringify(outcome.data, null, 2) : "");

            updateStep(step, (prevStep) => ({
              ...prevStep,
              toolCalls: prevStep.toolCalls.map((tc) =>
                tc.id === call.id
                  ? {
                      ...tc,
                      status: uiStatus,
                      content: displayContent,
                      proposal: outcome.proposal,
                    }
                  : tc,
              ),
            }));
            scrollToBottom();

            const resultPayloadForModel = isPendingConfirm
              ? JSON.stringify({
                  status: "pending_confirm",
                  message:
                    outcome.content ||
                    "已向站长展示待确认写入卡片，等待站长点击「确认执行」完成最终落库；请勿重复调用该工具。",
                  proposal: outcome.proposal,
                })
              : displayContent || JSON.stringify({ ok: isOk });

            toolResults.push({
              type: "tool_result",
              tool_use_id: call.id,
              content: resultPayloadForModel,
              is_error: !isOk,
            });
          }

          apiHistoryRef.current = [
            ...apiHistoryRef.current,
            { role: "user", content: toolResults },
          ];
        }
      } catch (err) {
        const isAbort =
          (err instanceof DOMException && err.name === "AbortError") ||
          (err instanceof Error && err.name === "AbortError");
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === turnId
              ? {
                  ...turn,
                  aborted: isAbort,
                  error: isAbort
                    ? undefined
                    : err instanceof Error
                      ? err.message
                      : "请求失败，请稍后重试",
                }
              : turn,
          ),
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setStreaming(false);
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === turnId ? { ...turn, streaming: false } : turn,
          ),
        );
        scrollToBottom();
      }
    },
    [isAdmin, remoteTools, thinkingEnabled, clearSelection, executeToolCall, scrollToBottom, stopStreaming],
  );

  // 响应外部唤起意图（如文章导读、划词问 AI、一句话记账、行情解读、命令面板 ? 提问）
  useEffect(() => {
    if (!pendingIntent || !isAdmin) return;
    const intent = pendingIntent;
    consumeIntent(intent.id);

    if (intent.autoSend && intent.prompt?.trim()) {
      const promptToRun = intent.prompt;
      const quoteToRun = intent.quote;
      queueMicrotask(() => {
        void sendPrompt(promptToRun, quoteToRun);
      });
      return;
    }

    if (intent.prompt !== undefined) {
      const nextDraft = intent.prompt;
      queueMicrotask(() => {
        setInput(nextDraft);
        textareaRef.current?.focus();
      });
    } else {
      queueMicrotask(() => {
        textareaRef.current?.focus();
      });
    }
  }, [pendingIntent, isAdmin, consumeIntent, sendPrompt]);

  // 处理待确认写入卡片的「确认执行」与「取消」
  const handleConfirmProposal = useCallback(
    async (toolCallId: string, proposalToken: string) => {
      setTurns((prev) =>
        prev.map((turn) => ({
          ...turn,
          steps: turn.steps.map((step) => ({
            ...step,
            toolCalls: step.toolCalls.map((tc) =>
              tc.id === toolCallId
                ? { ...tc, confirming: true, confirmError: undefined }
                : tc,
            ),
          })),
        })),
      );

      try {
        const res = await fetch("/api/assistant/proxy/tools", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "confirm", proposalToken }),
        });

        const rawText = await res.text().catch(() => "");
        let payload: ToolCallResponse = {};
        if (rawText) {
          try {
            payload = JSON.parse(rawText) as ToolCallResponse;
          } catch {
            payload = { ok: res.ok, content: rawText };
          }
        }

        if (!res.ok || payload.ok === false) {
          throw new Error(
            payload.error?.message || payload.content || `确认失败（HTTP ${res.status}）`,
          );
        }

        setTurns((prev) =>
          prev.map((turn) => ({
            ...turn,
            steps: turn.steps.map((step) => ({
              ...step,
              toolCalls: step.toolCalls.map((tc) =>
                tc.id === toolCallId
                  ? {
                      ...tc,
                      confirming: false,
                      status: "confirmed",
                      content: payload.content || "已确认执行并更新页面数据。",
                    }
                  : tc,
              ),
            })),
          })),
        );

        // 立即刷新当前 Next.js 页面服务端数据，使新记账/新说说实时呈现
        router.refresh();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "确认执行失败，请重试";
        setTurns((prev) =>
          prev.map((turn) => ({
            ...turn,
            steps: turn.steps.map((step) => ({
              ...step,
              toolCalls: step.toolCalls.map((tc) =>
                tc.id === toolCallId
                  ? { ...tc, confirming: false, confirmError: msg }
                  : tc,
              ),
            })),
          })),
        );
      }
    },
    [router],
  );

  const handleCancelProposal = useCallback((toolCallId: string) => {
    setTurns((prev) =>
      prev.map((turn) => ({
        ...turn,
        steps: turn.steps.map((step) => ({
          ...step,
          toolCalls: step.toolCalls.map((tc) =>
            tc.id === toolCallId ? { ...tc, status: "cancelled" } : tc,
          ),
        })),
      })),
    );
  }, []);

  const handleChipClick = (chip: QuickPromptChip) => {
    if (streaming) return;
    if (chip.mode === "send") {
      void sendPrompt(chip.prompt);
    } else {
      setInput(chip.prompt);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(chip.prompt.length, chip.prompt.length);
        }
      });
    }
  };

  const handleTextareaKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (!streaming) {
        void sendPrompt(input);
      }
    }
  };

  const quickChips = useMemo(() => getQuickChips(pageContext), [pageContext]);

  if (!isAdmin) return null;

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[70] flex justify-end">
          {/* 半透明背景遮罩 */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={closeCopilot}
            aria-hidden="true"
            className="fixed inset-0 bg-slate-950/25 backdrop-blur-[2px] dark:bg-slate-950/50"
          />

          {/* 右侧滑出毛玻璃抽屉 */}
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 320 }}
            role="dialog"
            aria-modal="true"
            aria-label="私人 AI 副驾"
            className="relative z-10 flex h-[100dvh] w-full flex-col border-l border-white/50 bg-white/92 text-slate-800 shadow-2xl backdrop-blur-2xl sm:w-[420px] md:w-[460px] dark:border-white/10 dark:bg-slate-900/94 dark:text-slate-100"
          >
            {/* 顶栏 */}
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200/70 px-4 py-3 dark:border-white/10">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-sky-500/25 bg-sky-500/10 text-sky-600 dark:border-sky-400/25 dark:bg-sky-400/12 dark:text-sky-300">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    私人 AI 副驾
                  </h2>
                  <p className="flex items-center gap-1.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                    <span>全站数据已接入</span>
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-pressed={thinkingEnabled}
                  onClick={() => setThinkingEnabled((prev) => !prev)}
                  title="切换深度思考模式"
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-500 ${
                    thinkingEnabled
                      ? "border-sky-500/45 bg-sky-500/15 text-sky-700 dark:border-sky-400/45 dark:bg-sky-400/18 dark:text-sky-200"
                      : "border-slate-200/80 bg-white/60 text-slate-500 hover:text-slate-800 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-400 dark:hover:text-slate-200"
                  }`}
                >
                  <Brain className="h-3 w-3" />
                  <span>深度思考</span>
                </button>

                <button
                  type="button"
                  onClick={clearConversation}
                  title="清空当前会话"
                  aria-label="清空当前会话"
                  className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-200/60 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-sky-500 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>

                <Link
                  href="/assistant"
                  onClick={closeCopilot}
                  title="打开完整版 /assistant"
                  aria-label="跳转到完整版 AI 助理"
                  className="inline-flex h-7 items-center gap-0.5 rounded-lg px-2 text-[11px] font-medium text-slate-500 transition hover:bg-slate-200/60 hover:text-sky-600 focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-300"
                >
                  <span>完整版</span>
                  <ArrowUpRight className="h-3 w-3" />
                </Link>

                <button
                  type="button"
                  onClick={closeCopilot}
                  title="关闭 (Esc / Ctrl+J)"
                  aria-label="关闭 AI 副驾抽屉"
                  className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-200/60 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-sky-500 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </header>

            {/* 页面感知胶囊条 */}
            <div className="shrink-0 border-b border-slate-200/60 bg-slate-50/65 px-4 py-2 dark:border-white/8 dark:bg-slate-900/55">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex min-w-0 items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <Compass className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                  <span className="truncate font-medium">{pageContext.title}</span>
                </span>
                <span className="shrink-0 rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  {pageContext.path}
                </span>
              </div>

              {/* 划词引用选区胶囊 */}
              {pageContext.selection && (
                <div className="mt-2 flex items-start justify-between gap-2 rounded-xl border border-sky-500/25 bg-sky-500/8 px-2.5 py-1.5 text-xs text-slate-700 dark:border-sky-400/20 dark:bg-sky-400/10 dark:text-slate-200">
                  <div className="flex min-w-0 items-start gap-1.5">
                    <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-500" />
                    <p className="line-clamp-2 text-[11.5px] leading-snug">
                      {pageContext.selection}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={clearSelection}
                    aria-label="移除引用选区"
                    className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-500/10 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* 对话消息流 */}
            <div
              ref={scrollContainerRef}
              className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4"
            >
              {turns.length === 0 ? (
                <div className="flex h-full flex-col justify-center py-6">
                  <div className="rounded-2xl border border-slate-200/70 bg-white/70 p-4 shadow-2xs backdrop-blur-md dark:border-white/10 dark:bg-slate-800/50">
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                      你好，站长。当前已感知「{pageContext.title}」
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      你可以直接查询账本流水、分析证券持仓、总结当前文章，或通过一句话指令记账与发布说说（所有写入操作均需你二次确认）。
                    </p>

                    <div className="mt-3.5 flex flex-wrap gap-1.5">
                      {quickChips.map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() => handleChipClick(chip)}
                          className="inline-flex items-center gap-1 rounded-full border border-slate-200/80 bg-white/90 px-3 py-1.5 text-xs text-slate-700 transition hover:border-sky-400/60 hover:text-sky-600 dark:border-white/10 dark:bg-slate-900/75 dark:text-slate-200 dark:hover:border-sky-400/50 dark:hover:text-sky-300 cursor-pointer"
                        >
                          <Sparkles className="h-3 w-3 text-sky-500" />
                          <span>{chip.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                turns.map((turn) => (
                  <div key={turn.id} className="space-y-3">
                    {/* 站长提问气泡 */}
                    <div className="flex flex-col items-end">
                      {turn.quote && (
                        <div className="mb-1 max-w-[88%] rounded-xl border border-slate-200/70 bg-slate-100/80 px-3 py-1.5 text-[11px] text-slate-500 dark:border-white/10 dark:bg-slate-800/70 dark:text-slate-400">
                          <span className="line-clamp-2">「{turn.quote}」</span>
                        </div>
                      )}
                      <div className="max-w-[88%] rounded-2xl rounded-tr-sm bg-sky-600 px-3.5 py-2 text-[13.5px] leading-relaxed text-white shadow-xs">
                        <p className="whitespace-pre-wrap">{turn.userText}</p>
                      </div>
                    </div>

                    {/* AI 副驾回复气泡 */}
                    <div className="flex flex-col items-start">
                      <div className="w-full rounded-2xl rounded-tl-sm border border-slate-200/75 bg-white/85 px-3.5 py-2.5 shadow-2xs dark:border-white/10 dark:bg-slate-800/70">
                        {turn.steps.map((step, idx) => {
                          const isLastStep = idx === turn.steps.length - 1;
                          const isActivelyThinking =
                            turn.streaming &&
                            isLastStep &&
                            Boolean(step.thinking) &&
                            !step.text &&
                            step.toolCalls.length === 0;

                          return (
                            <div key={`${turn.id}-step-${idx}`}>
                              {step.thinking && (
                                <ThinkingAccordion
                                  thinking={step.thinking}
                                  active={isActivelyThinking}
                                />
                              )}

                              {step.text && <CopilotMarkdown content={step.text} />}

                              {step.toolCalls.map((tc) => (
                                <ToolExecutionCard
                                  key={tc.id}
                                  toolCall={tc}
                                  onConfirmProposal={handleConfirmProposal}
                                  onCancelProposal={handleCancelProposal}
                                />
                              ))}
                            </div>
                          );
                        })}

                        {turn.streaming &&
                          turn.steps.every(
                            (s) => !s.text && !s.thinking && s.toolCalls.length === 0,
                          ) && (
                            <div className="flex items-center gap-2 py-1 text-xs text-slate-400">
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-500" />
                              <span>正在响应…</span>
                            </div>
                          )}

                        {turn.aborted && (
                          <p className="mt-1.5 text-[11px] text-slate-400">已停止生成</p>
                        )}

                        {turn.error && (
                          <p className="mt-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-600 dark:text-rose-300">
                            {turn.error}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* 场景快捷胶囊横条（已有对话时保留轻量入口） */}
            {turns.length > 0 && (
              <div className="flex shrink-0 gap-1.5 overflow-x-auto border-t border-slate-200/60 px-4 py-2 dark:border-white/8">
                {quickChips.map((chip) => (
                  <button
                    key={`bar-${chip.label}`}
                    type="button"
                    disabled={streaming}
                    onClick={() => handleChipClick(chip)}
                    className="shrink-0 rounded-full border border-slate-200/80 bg-white/75 px-2.5 py-1 text-[11px] text-slate-600 transition hover:border-sky-400/60 hover:text-sky-600 disabled:opacity-50 dark:border-white/10 dark:bg-slate-800/75 dark:text-slate-300 dark:hover:text-sky-300 cursor-pointer"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            )}

            {/* 底部输入区 */}
            <div className="shrink-0 border-t border-slate-200/70 bg-white/80 p-3 dark:border-white/10 dark:bg-slate-900/80">
              <div className="flex items-end gap-2 rounded-2xl border border-slate-200/80 bg-white px-3 py-2 shadow-2xs focus-within:border-sky-500/60 dark:border-white/12 dark:bg-slate-800/90">
                <textarea
                  ref={textareaRef}
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleTextareaKeyDown}
                  placeholder={
                    pageContext.selection
                      ? "针对上方引用选区提问（直接回车可让 AI 深入解读）…"
                      : "输入问题或全站指令（Enter 发送，Shift+Enter 换行）…"
                  }
                  className="max-h-28 min-h-[40px] flex-1 resize-none bg-transparent text-xs sm:text-[13px] leading-relaxed text-slate-800 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
                />

                {streaming ? (
                  <button
                    type="button"
                    onClick={stopStreaming}
                    aria-label="停止生成"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-rose-500 text-white transition hover:bg-rose-600 cursor-pointer"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!input.trim() && !pageContext.selection}
                    onClick={() => void sendPrompt(input)}
                    aria-label="发送消息"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-sky-600 text-white transition hover:bg-sky-500 disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
              <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] text-slate-400">
                <span>快捷键 Ctrl+J 随时唤起或收起</span>
                <span>写入操作均需确认后生效</span>
              </div>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
