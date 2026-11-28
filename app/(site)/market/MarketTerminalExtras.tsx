"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  BookOpen,
  Eye,
  EyeOff,
  Plus,
  Trash2,
  Wallet,
} from "lucide-react";
import type { MarketCurrencyTotals, MarketQuoteItem } from "@/server/modules/market/contracts";
import type {
  InvestmentMemoAction,
  InvestmentMemoView,
} from "@/server/modules/market/memos";
import { formatSignedPct, money } from "./market-format";

export type MarketColorScheme = "cn" | "us";

const PRIVACY_KEY = "market-privacy-mask";
const SCHEME_KEY = "market-color-scheme";
const PREFS_EVENT = "market-terminal-prefs";

function subscribePrefs(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => onStoreChange();
  window.addEventListener(PREFS_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(PREFS_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function useMarketTerminalPrefs() {
  const privacyMask = useSyncExternalStore(
    subscribePrefs,
    () => {
      try {
        return window.localStorage.getItem(PRIVACY_KEY) === "1";
      } catch {
        return false;
      }
    },
    () => false,
  );

  const colorScheme = useSyncExternalStore<MarketColorScheme>(
    subscribePrefs,
    () => {
      try {
        return window.localStorage.getItem(SCHEME_KEY) === "us" ? "us" : "cn";
      } catch {
        return "cn";
      }
    },
    () => "cn",
  );

  const togglePrivacy = useCallback(() => {
    try {
      const next = window.localStorage.getItem(PRIVACY_KEY) !== "1";
      window.localStorage.setItem(PRIVACY_KEY, next ? "1" : "0");
      window.dispatchEvent(new Event(PREFS_EVENT));
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleColorScheme = useCallback(() => {
    try {
      const cur = window.localStorage.getItem(SCHEME_KEY) === "us" ? "us" : "cn";
      const next: MarketColorScheme = cur === "cn" ? "us" : "cn";
      window.localStorage.setItem(SCHEME_KEY, next);
      window.dispatchEvent(new Event(PREFS_EVENT));
    } catch {
      // ignore storage errors
    }
  }, []);

  return { privacyMask, colorScheme, togglePrivacy, toggleColorScheme };
}

export function themedTrendClass(
  value: number,
  scheme: MarketColorScheme,
  flat = false,
): string {
  if (value > 0) {
    return scheme === "cn"
      ? "text-rose-500"
      : "text-emerald-600 dark:text-emerald-400";
  }
  if (value < 0) {
    return scheme === "cn"
      ? "text-emerald-600 dark:text-emerald-400"
      : "text-rose-500";
  }
  return flat ? "text-slate-400" : "text-slate-600 dark:text-slate-300";
}

const ACTION_META: Record<
  InvestmentMemoAction,
  { label: string; badgeClass: string }
> = {
  buy: {
    label: "建仓 / 加仓",
    badgeClass:
      "border-rose-400/40 bg-rose-500/12 text-rose-600 dark:text-rose-300",
  },
  sell: {
    label: "减仓 / 止盈",
    badgeClass:
      "border-emerald-400/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  },
  watch: {
    label: "重点观察",
    badgeClass:
      "border-amber-400/40 bg-amber-500/12 text-amber-700 dark:text-amber-300",
  },
  note: {
    label: "投研复盘",
    badgeClass:
      "border-sky-400/40 bg-sky-500/12 text-sky-700 dark:text-sky-300",
  },
};

export function NetWorthBanner({
  cashBalances,
  totals,
  privacyMask,
  onTogglePrivacy,
  colorScheme,
  onToggleColorScheme,
}: {
  cashBalances: { cny: number; usd: number; accountCount: number } | null;
  totals: MarketCurrencyTotals[];
  privacyMask: boolean;
  onTogglePrivacy: () => void;
  colorScheme: MarketColorScheme;
  onToggleColorScheme: () => void;
}) {
  const cnyStock = totals.find((t) => t.currency === "CNY") ?? null;
  const usdStock = totals.find((t) => t.currency === "USD") ?? null;
  const cashCny = cashBalances?.cny ?? 0;
  const stockCny = cnyStock?.value ?? 0;
  const netWorthCny = cashCny + stockCny;
  const profitCny = cnyStock?.profit ?? null;
  const costCny = cnyStock?.cost ?? 0;
  const profitPctCny =
    profitCny !== null && costCny > 0 ? (profitCny / costCny) * 100 : null;

  const upColor =
    colorScheme === "cn"
      ? "text-rose-500"
      : "text-emerald-600 dark:text-emerald-400";
  const downColor =
    colorScheme === "cn"
      ? "text-emerald-600 dark:text-emerald-400"
      : "text-rose-500";
  const pnlColor =
    profitCny === null || profitCny === 0
      ? "text-slate-600 dark:text-slate-300"
      : profitCny > 0
        ? upColor
        : downColor;

  const mask = (formatted: string) => (privacyMask ? "****" : formatted);

  return (
    <section
      aria-label="站长个人资产总净值"
      className="rounded-2xl border border-white/45 bg-white/55 px-4 py-3.5 backdrop-blur-md dark:border-white/10 dark:bg-slate-900/55"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="grid h-7 w-7 place-items-center rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-300">
            <Wallet className="h-4 w-4" />
          </span>
          <div>
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              个人资产总净值（站长专属视图）
            </p>
            <p className="text-[11px] text-slate-400">
              自动合并个人账本现金余额与证券持仓实时市值 · 访客不可见
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleColorScheme}
            className="inline-flex items-center gap-1 rounded-full border border-white/50 bg-white/60 px-2.5 py-1 text-[11px] text-slate-600 transition hover:border-sky-400 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-300 cursor-pointer"
            title="切换涨跌配色习惯"
          >
            <ArrowLeftRight className="h-3 w-3" />
            {colorScheme === "cn" ? "红涨绿跌" : "绿涨红跌"}
          </button>

          <button
            type="button"
            onClick={onTogglePrivacy}
            className="inline-flex items-center gap-1 rounded-full border border-white/50 bg-white/60 px-2.5 py-1 text-[11px] text-slate-600 transition hover:border-sky-400 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-300 cursor-pointer"
            title={privacyMask ? "显示真实金额" : "隐藏敏感金额"}
          >
            {privacyMask ? (
              <>
                <Eye className="h-3 w-3" />
                显示金额
              </>
            ) : (
              <>
                <EyeOff className="h-3 w-3" />
                金额脱敏
              </>
            )}
          </button>
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-white/35 pt-3 text-xs dark:border-white/10 sm:grid-cols-4">
        <div>
          <dt className="text-[11px] text-slate-400">人民币总净值</dt>
          <dd className="mt-0.5 text-base font-bold tabular-nums text-slate-800 dark:text-white">
            {mask(money(netWorthCny, "CNY"))}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-slate-400">
            账本现金 ({cashBalances?.accountCount ?? 0} 账户)
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">
            {mask(money(cashCny, "CNY"))}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-slate-400">人民币证券市值</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">
            {cnyStock?.value != null ? mask(money(cnyStock.value, "CNY")) : "¥0.00"}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-slate-400">
            {usdStock?.value != null ? "美元持仓 / 人民币浮盈" : "持仓累计浮盈"}
          </dt>
          <dd className={`mt-0.5 text-sm font-semibold tabular-nums ${pnlColor}`}>
            {profitCny !== null
              ? `${mask(money(profitCny, "CNY", "stock", true))}${
                  profitPctCny !== null ? ` (${formatSignedPct(profitPctCny)})` : ""
                }`
              : usdStock?.value != null
                ? mask(money(usdStock.value, "USD"))
                : "—"}
          </dd>
        </div>
      </dl>
    </section>
  );
}

export function InvestmentMemoPanel({
  selected,
  memos,
  isAdmin,
  onCreated,
  onDeleted,
}: {
  selected: MarketQuoteItem;
  memos: InvestmentMemoView[];
  isAdmin: boolean;
  onCreated: (memo: InvestmentMemoView) => void;
  onDeleted: (id: number) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [action, setAction] = useState<InvestmentMemoAction>("note");
  const [price, setPrice] = useState<string>(
    selected.price > 0 ? String(selected.price) : "",
  );
  const [note, setNote] = useState("");
  const [postSlug, setPostSlug] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const symbolMemos = memos.filter((m) => m.watch_id === selected.id);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim() || submitting) return;
    setSubmitting(true);
    setErr(null);
    try {
      const res = await fetch("/api/assistant/proxy/memos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "add",
          watchId: selected.id,
          action,
          price: price.trim() ? Number(price) : null,
          note: note.trim(),
          postSlug: postSlug.trim(),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        memo?: InvestmentMemoView;
        error?: { message?: string };
      };
      if (!res.ok || !data.memo) {
        throw new Error(data.error?.message || "保存复盘笔记失败");
      }
      onCreated(data.memo);
      setNote("");
      setPostSlug("");
      setAdding(false);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(id: number) {
    try {
      const res = await fetch("/api/assistant/proxy/memos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "delete", id }),
      });
      if (res.ok) onDeleted(id);
    } catch {
      // ignore
    }
  }

  if (symbolMemos.length === 0 && !isAdmin) return null;

  return (
    <div className="mt-4 rounded-xl border border-white/40 bg-white/40 p-3.5 dark:border-white/10 dark:bg-slate-800/40">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <BookOpen className="h-3.5 w-3.5 text-sky-500" />
          <span>投研买卖与观察复盘记录（{symbolMemos.length}）</span>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setPrice(selected.price > 0 ? String(selected.price) : "");
              setAdding((v) => !v);
            }}
            className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-500/18 dark:text-sky-300 cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            {adding ? "收起" : "记一笔复盘"}
          </button>
        )}
      </div>

      {isAdmin && adding && (
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-3 space-y-2.5 rounded-xl border border-white/40 bg-white/65 p-3 text-xs dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={action}
              onChange={(e) => setAction(e.target.value as InvestmentMemoAction)}
              className="h-7 rounded-lg border border-slate-200/80 bg-white px-2 text-xs text-slate-700 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="note">投研复盘</option>
              <option value="buy">建仓 / 加仓逻辑</option>
              <option value="sell">减仓 / 止盈逻辑</option>
              <option value="watch">重点观察点位</option>
            </select>
            <input
              type="number"
              step="0.0001"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="当时参考价（可选）"
              className="h-7 w-36 rounded-lg border border-slate-200/80 bg-white px-2.5 text-xs tabular-nums text-slate-700 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
            />
            <input
              type="text"
              value={postSlug}
              onChange={(e) => setPostSlug(e.target.value)}
              placeholder="关联文章 slug（可选）"
              className="h-7 flex-1 min-w-[140px] rounded-lg border border-slate-200/80 bg-white px-2.5 text-xs text-slate-700 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
            />
          </div>
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={`记录对 ${selected.name} (${selected.code}) 的核心交易逻辑、估值判断或风险点…`}
            className="w-full rounded-lg border border-slate-200/80 bg-white p-2 text-xs text-slate-700 focus:border-sky-400 focus:outline-none dark:border-white/10 dark:bg-slate-800 dark:text-slate-200"
          />
          <div className="flex items-center justify-between">
            {err ? <span className="text-[11px] text-rose-500">{err}</span> : <span className="text-[11px] text-slate-400">仅公开交易逻辑与参考点位，不展示持仓金额</span>}
            <button
              type="submit"
              disabled={submitting || !note.trim()}
              className="rounded-full bg-sky-600 px-3.5 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? "保存中…" : "保存复盘"}
            </button>
          </div>
        </form>
      )}

      {symbolMemos.length === 0 ? (
        <p className="mt-2 text-[11px] text-slate-400">
          暂无该标的复盘记录，点击右上角「记一笔复盘」沉淀买卖点与估值逻辑。
        </p>
      ) : (
        <ul className="mt-2.5 space-y-2">
          {symbolMemos.map((memo) => {
            const meta = ACTION_META[memo.action] ?? ACTION_META.note;
            const dateStr = new Date(memo.occurred_at).toISOString().slice(0, 10);
            return (
              <li
                key={memo.id}
                className="rounded-lg border border-white/40 bg-white/55 px-3 py-2 text-xs dark:border-white/10 dark:bg-slate-900/50"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                    <span className="tabular-nums text-[11px] text-slate-400">{dateStr}</span>
                    {memo.price !== null && (
                      <span className="tabular-nums text-[11px] font-medium text-slate-600 dark:text-slate-300">
                        @{money(memo.price, selected.currency, selected.kind)}
                      </span>
                    )}
                    {memo.post_slug && (
                      <Link
                        href={`/posts/${memo.post_slug}`}
                        className="text-[11px] text-sky-600 hover:underline dark:text-sky-400"
                      >
                        关联研报 →
                      </Link>
                    )}
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(memo.id)}
                      className="text-slate-400 hover:text-rose-500 cursor-pointer"
                      title="删除此条复盘"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-slate-700 dark:text-slate-200">
                  {memo.note}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
