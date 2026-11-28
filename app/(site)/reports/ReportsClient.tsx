"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  BookOpen,
  CalendarRange,
  CheckCircle2,
  Clapperboard,
  Eye,
  EyeOff,
  FileText,
  Gamepad2,
  Loader2,
  MessageSquare,
  PieChart,
  Send,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useAIContext } from "@/components/ai/AIContextProvider";
import { formatMoney } from "@/lib/format";
import { describeSiteAdminError, siteAdminRequest } from "@/lib/site-admin-request";
import type {
  GenerateReportResult,
  LifeReportView,
  PrivateLedgerBreakdown,
  ReportsPublicBundle,
} from "@/server/modules/reports";

type ActiveTab = "weekly" | "annual" | "archive";

const COLLECTION_KIND_LABELS: Record<string, string> = {
  link: "网页书签",
  book: "书单",
  movie: "影像",
  music: "唱片",
  item: "好物",
  idea: "灵感",
};

export default function ReportsClient({
  initialBundle,
  pageTitle,
}: {
  initialBundle: ReportsPublicBundle;
  pageTitle: string;
}) {
  const router = useRouter();
  const { isAdmin, setPageContext } = useAIContext();

  const [bundle, setBundle] = useState<ReportsPublicBundle>(initialBundle);
  const [tab, setTab] = useState<ActiveTab>("weekly");
  const [selectedArchiveKey, setSelectedArchiveKey] = useState<string | null>(
    initialBundle.archive[0]?.periodKey ?? null,
  );

  // Admin controls
  const [pushFeishu, setPushFeishu] = useState(false);
  const [generatingKind, setGeneratingKind] = useState<"weekly" | "annual" | "feishu" | null>(
    null,
  );
  const [statusToast, setStatusToast] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  // Admin-only client-queried private RMB amounts (never in SSR HTML)
  const [privateLedgers, setPrivateLedgers] = useState<{
    week: PrivateLedgerBreakdown | null;
    year: PrivateLedgerBreakdown | null;
  }>({ week: null, year: null });
  const [maskAmounts, setMaskAmounts] = useState(true);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    siteAdminRequest<{
      ok: boolean;
      weekLedger: PrivateLedgerBreakdown;
      yearLedger: PrivateLedgerBreakdown;
    }>("/api/assistant/proxy/reports", {
      method: "POST",
      body: JSON.stringify({
        action: "admin-ledger",
        weekKey: bundle.currentWeek.periodKey,
        yearKey: bundle.currentYear.periodKey,
      }),
    })
      .then((res) => {
        if (cancelled || !res?.ok) return;
        setPrivateLedgers({
          week: res.weekLedger,
          year: res.yearLedger,
        });
      })
      .catch(() => {
        // Proxy may not be mounted yet or session expired; fail silently for read view
      });

    return () => {
      cancelled = true;
    };
  }, [isAdmin, bundle.currentWeek.periodKey, bundle.currentYear.periodKey]);

  const activeReport: LifeReportView = useMemo(() => {
    if (tab === "weekly") return bundle.currentWeek;
    if (tab === "annual") return bundle.currentYear;
    return (
      bundle.archive.find((item) => item.periodKey === selectedArchiveKey) ??
      bundle.archive[0] ??
      bundle.currentWeek
    );
  }, [tab, bundle, selectedArchiveKey]);

  const activePrivateLedger = useMemo(() => {
    if (!isAdmin) return null;
    if (activeReport.periodKey === bundle.currentWeek.periodKey) {
      return privateLedgers.week;
    }
    if (activeReport.periodKey === bundle.currentYear.periodKey) {
      return privateLedgers.year;
    }
    return null;
  }, [isAdmin, activeReport.periodKey, bundle.currentWeek.periodKey, bundle.currentYear.periodKey, privateLedgers]);

  useEffect(() => {
    if (!isAdmin) return;
    setPageContext({
      pageType: "reports",
      title: `${pageTitle} · ${activeReport.periodKey}`,
      summary: `当前查看周期 ${activeReport.periodKey}（${activeReport.rangeLabel}）：文章 ${activeReport.metrics.posts.publishedCount} 篇，储蓄率 ${activeReport.metrics.ledger.savingsRatePct ?? "—"}%。`,
      meta: {
        periodKey: activeReport.periodKey,
        kind: activeReport.kind,
        metrics: activeReport.metrics,
      },
    });
  }, [isAdmin, pageTitle, activeReport, setPageContext]);

  const triggerGenerate = useCallback(
    async (
      targetKind: "weekly" | "annual",
      overridePushFeishu?: boolean,
      slot?: "weekly" | "annual" | "feishu",
    ) => {
      if (!isAdmin || generatingKind) return;
      const targetPeriodKey =
        targetKind === "annual"
          ? bundle.currentYear.periodKey
          : bundle.currentWeek.periodKey;
      const shouldPush = overridePushFeishu ?? pushFeishu;

      setGeneratingKind(slot ?? targetKind);
      setStatusToast(null);
      try {
        const res = await siteAdminRequest<{ ok: boolean } & GenerateReportResult>(
          "/api/assistant/proxy/reports",
          {
            method: "POST",
            body: JSON.stringify({
              action: "generate",
              periodKey: targetPeriodKey,
              kind: targetKind,
              pushFeishu: shouldPush,
            }),
          },
        );

        const updatedReport = res.report;
        setBundle((prev) => {
          const nextArchive = [
            updatedReport,
            ...prev.archive.filter((r) => r.periodKey !== updatedReport.periodKey),
          ].sort((a, b) => b.periodKey.localeCompare(a.periodKey));
          return {
            ...prev,
            currentWeek:
              updatedReport.periodKey === prev.currentWeek.periodKey
                ? updatedReport
                : prev.currentWeek,
            currentYear:
              updatedReport.periodKey === prev.currentYear.periodKey
                ? updatedReport
                : prev.currentYear,
            archive: nextArchive,
          };
        });
        setTab(targetKind);

        const aiTag = res.aiSource === "deepseek" ? "DeepSeek 深度评述" : "结构化复盘评述";
        const feishuTag = shouldPush
          ? res.pushed
            ? " · 已同步推送飞书"
            : ` · 飞书未送达（${res.pushResult?.reason ?? "请检查通知通道配置"}）`
          : "";
        setStatusToast({
          tone: shouldPush && !res.pushed ? "error" : "ok",
          text: `${updatedReport.periodKey} 已归档（${aiTag}${feishuTag}）`,
        });
        router.refresh();
      } catch (err) {
        setStatusToast({
          tone: "error",
          text: describeSiteAdminError(err),
        });
      } finally {
        setGeneratingKind(null);
      }
    },
    [
      isAdmin,
      generatingKind,
      bundle.currentYear.periodKey,
      bundle.currentWeek.periodKey,
      pushFeishu,
      router,
    ],
  );

  const m = activeReport.metrics;
  const paragraphs = activeReport.narrative
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="space-y-6">
      {/* 顶栏标题与周期切换 */}
      <header className="flex flex-col gap-4 border-b border-slate-200/70 pb-5 dark:border-white/10 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/70 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
            <Sparkles className="h-3 w-3 text-sky-500" />
            QUANTIFIED LIFE · 量化生活志
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white md:text-3xl">
            {pageTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            用真实创作、阅读、视听与储蓄秩序，为每一周与每一年留存客观切片。
          </p>
        </div>

        <div
          role="tablist"
          aria-label="报告维度切换"
          className="inline-flex self-start rounded-xl border border-slate-200/80 bg-white/65 p-1 backdrop-blur-md dark:border-white/10 dark:bg-slate-900/65"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "weekly"}
            onClick={() => setTab("weekly")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === "weekly"
                ? "bg-slate-900 text-white shadow-sm dark:bg-white dark:text-slate-900"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
            }`}
          >
            <CalendarRange className="h-3.5 w-3.5" />
            本周概览 ({bundle.currentWeek.periodKey})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "annual"}
            onClick={() => setTab("annual")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === "annual"
                ? "bg-slate-900 text-white shadow-sm dark:bg-white dark:text-slate-900"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
            }`}
          >
            <TrendingUp className="h-3.5 w-3.5" />
            年度长卷 ({bundle.currentYear.periodKey})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "archive"}
            onClick={() => setTab("archive")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === "archive"
                ? "bg-slate-900 text-white shadow-sm dark:bg-white dark:text-slate-900"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
            }`}
          >
            <Archive className="h-3.5 w-3.5" />
            历史归档 ({bundle.archive.length})
          </button>
        </div>
      </header>

      {/* 站长管理控制条（仅站长登录态可见） */}
      {isAdmin && (
        <section
          aria-label="站长复盘生成工具栏"
          className="rounded-2xl border border-sky-500/25 bg-white/75 p-4 backdrop-blur-xl dark:border-sky-400/20 dark:bg-slate-900/75"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                站长控制台
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200/80 bg-slate-50/80 px-3 py-1 text-xs text-slate-600 dark:border-white/10 dark:bg-slate-800/70 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={pushFeishu}
                  onChange={(e) => setPushFeishu(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-sky-600"
                />
                生成时同步推飞书
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={generatingKind !== null}
                onClick={() => void triggerGenerate("weekly")}
                className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100"
              >
                {generatingKind === "weekly" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                AI 生成本周复盘
              </button>

              <button
                type="button"
                disabled={generatingKind !== null}
                onClick={() => void triggerGenerate("annual")}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300/80 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-800 transition hover:border-sky-400 hover:text-sky-600 disabled:opacity-50 dark:border-white/15 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-sky-400"
              >
                {generatingKind === "annual" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CalendarRange className="h-3.5 w-3.5" />
                )}
                生成年度回顾
              </button>

              <button
                type="button"
                disabled={generatingKind !== null}
                onClick={() =>
                  void triggerGenerate(
                    activeReport.kind === "annual" ? "annual" : "weekly",
                    true,
                    "feishu",
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/35 bg-sky-500/10 px-3.5 py-1.5 text-xs font-medium text-sky-700 transition hover:bg-sky-500/20 disabled:opacity-50 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-300"
              >
                {generatingKind === "feishu" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                同步推飞书
              </button>
            </div>
          </div>

          {statusToast && (
            <p
              className={`mt-2.5 text-xs ${
                statusToast.tone === "ok"
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-rose-500"
              }`}
            >
              {statusToast.text}
            </p>
          )}
        </section>
      )}

      {/* 历史归档周期选择器 */}
      {tab === "archive" && (
        <section
          aria-label="历史归档列表"
          className="rounded-2xl border border-white/40 bg-white/60 p-4 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/60"
        >
          {bundle.archive.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
              尚未归档历史周报或年报。站长点击上方「AI 生成本周复盘」即可落库首篇归档。
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {bundle.archive.map((item) => {
                const selected = activeReport.periodKey === item.periodKey;
                return (
                  <button
                    key={item.periodKey}
                    type="button"
                    onClick={() => setSelectedArchiveKey(item.periodKey)}
                    className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs transition ${
                      selected
                        ? "border-sky-500 bg-sky-500/12 font-semibold text-sky-700 dark:text-sky-300"
                        : "border-slate-200/70 bg-white/70 text-slate-600 hover:border-sky-300 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-300"
                    }`}
                  >
                    <span className="font-mono">{item.periodKey}</span>
                    <span className="text-[11px] opacity-75">
                      {item.kind === "annual" ? "年报" : "周报"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* 主报告书卷主体 */}
      <article className="rounded-3xl border border-white/50 bg-white/75 p-6 shadow-sm backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/75 sm:p-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200/70 pb-4 dark:border-white/10">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-semibold uppercase tracking-wider text-sky-600 dark:text-sky-400">
                {activeReport.periodKey}
              </span>
              <span className="text-xs text-slate-400">·</span>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {activeReport.rangeLabel}
              </span>
              {activeReport.archived && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  已归档
                </span>
              )}
            </div>
            <h2 className="mt-1 text-xl font-bold text-slate-900 dark:text-white sm:text-2xl">
              {activeReport.title}
            </h2>
          </div>
          {activeReport.updatedAt && (
            <span className="text-[11px] text-slate-400">
              归档更新于 {new Date(activeReport.updatedAt).toLocaleString("zh-CN")}
            </span>
          )}
        </div>

        {/* AI 叙事评述长卷 */}
        <div className="mt-5 rounded-2xl border border-slate-200/60 bg-slate-50/70 p-5 dark:border-white/8 dark:bg-slate-800/45">
          <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-widest text-slate-400">
            EDITORIAL REVIEW · 周期复盘评述
          </p>
          <div className="space-y-3 text-sm leading-7 text-slate-700 dark:text-slate-200 sm:text-[15px]">
            {paragraphs.map((para, idx) => (
              <p key={idx}>{para}</p>
            ))}
          </div>
        </div>

        {/* 核心量化指标八宫格 */}
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MetricCard
            icon={<FileText className="h-4 w-4 text-sky-500" />}
            label="专栏创作"
            primary={`${m.posts.publishedCount} 篇`}
            secondary={`共 ${m.posts.totalWords.toLocaleString("zh-CN")} 字`}
          />
          <MetricCard
            icon={<MessageSquare className="h-4 w-4 text-indigo-500" />}
            label="碎碎念"
            primary={`${m.chatters.count} 条`}
            secondary="日常灵感切片"
          />
          <MetricCard
            icon={<BookOpen className="h-4 w-4 text-amber-500" />}
            label="书架阅读"
            primary={`${m.library.readingCount} 在读`}
            secondary={`本期读完 ${m.library.finishedCount} 本`}
          />
          <MetricCard
            icon={<Clapperboard className="h-4 w-4 text-rose-500" />}
            label="视听记录"
            primary={`${m.watch.watchingCount} 在看`}
            secondary={`本期看完 ${m.watch.watchedCount} 部`}
          />
          <MetricCard
            icon={<Gamepad2 className="h-4 w-4 text-violet-500" />}
            label="游戏投入"
            primary={`${m.games.totalHours} h`}
            secondary={`在玩 ${m.games.playingCount} · 通关 ${m.games.finishedCount}`}
          />
          <MetricCard
            icon={<Archive className="h-4 w-4 text-teal-500" />}
            label="新增收藏"
            primary={`${m.collections.addedCount} 条`}
            secondary={
              m.collections.byKind
                .slice(0, 2)
                .map((k) => `${COLLECTION_KIND_LABELS[k.kind] ?? k.kind} ${k.count}`)
                .join(" · ") || "公开知识库沉淀"
            }
          />
          <MetricCard
            icon={<TrendingUp className="h-4 w-4 text-emerald-500" />}
            label="证券观察池"
            primary={`${m.market.trackedCount} 只`}
            secondary={`A股 ${m.market.cnCount} · 美股 ${m.market.usCount} · 基金 ${m.market.fundCount}`}
          />
          <MetricCard
            icon={<PieChart className="h-4 w-4 text-sky-600" />}
            label="本期储蓄率"
            primary={
              m.ledger.savingsRatePct !== null ? `${m.ledger.savingsRatePct}%` : "—"
            }
            secondary={
              m.ledger.txCount > 0
                ? `基于 ${m.ledger.txCount} 笔收支脱敏核算`
                : "本期暂无记账流水"
            }
          />
        </div>

        {/* 消费结构占比（严格公开百分比，站长态可选查看真实金额） + 创作与书影音明细 */}
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          {/* 左列：储蓄率与消费结构 */}
          <div className="rounded-2xl border border-slate-200/70 bg-white/60 p-4 dark:border-white/10 dark:bg-slate-800/40">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                消费结构占比（脱敏百分比）
              </h3>
              {isAdmin && activePrivateLedger && (
                <button
                  type="button"
                  onClick={() => setMaskAmounts((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200/80 px-2.5 py-0.5 text-[11px] text-slate-600 hover:border-sky-400 dark:border-white/10 dark:text-slate-300"
                >
                  {maskAmounts ? (
                    <>
                      <Eye className="h-3 w-3" />
                      显示站长金额
                    </>
                  ) : (
                    <>
                      <EyeOff className="h-3 w-3" />
                      隐藏金额
                    </>
                  )}
                </button>
              )}
            </div>

            {isAdmin && activePrivateLedger && (
              <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-slate-900/5 p-2.5 text-xs tabular-nums dark:bg-white/5">
                <div>
                  <span className="block text-[10px] text-slate-400">站长收入</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    {maskAmounts
                      ? "¥ ****"
                      : formatMoney(activePrivateLedger.income, { currency: "CNY" })}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-400">站长支出</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    {maskAmounts
                      ? "¥ ****"
                      : formatMoney(activePrivateLedger.expense, { currency: "CNY" })}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] text-slate-400">净结余</span>
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                    {maskAmounts
                      ? "¥ ****"
                      : formatMoney(activePrivateLedger.net, {
                          currency: "CNY",
                          sign: true,
                        })}
                  </span>
                </div>
              </div>
            )}

            {m.ledger.expenseStructure.length === 0 ? (
              <p className="mt-6 py-4 text-center text-xs text-slate-400">
                该周期内暂无消费分类结构数据
              </p>
            ) : (
              <ul className="mt-3.5 space-y-2.5">
                {m.ledger.expenseStructure.slice(0, 6).map((item) => {
                  const privateCat =
                    !maskAmounts && activePrivateLedger
                      ? activePrivateLedger.byCategory.find(
                          (c) => c.category === item.category,
                        )
                      : null;
                  return (
                    <li key={item.category} className="space-y-1">
                      <div className="flex items-center justify-between text-xs tabular-nums">
                        <span className="font-medium text-slate-700 dark:text-slate-200">
                          {item.category}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">
                          {privateCat
                            ? `${formatMoney(privateCat.amount, { currency: "CNY" })} · `
                            : ""}
                          {item.sharePct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70 dark:bg-slate-700/60">
                        <div
                          className="h-full rounded-full bg-sky-500/80 dark:bg-sky-400/80"
                          style={{ width: `${Math.min(100, Math.max(2, item.sharePct))}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* 右列：本期创作与书影音作品切片 */}
          <div className="rounded-2xl border border-slate-200/70 bg-white/60 p-4 dark:border-white/10 dark:bg-slate-800/40">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              本期创作与精神输入足迹
            </h3>

            <div className="mt-3 space-y-3 text-xs">
              {m.posts.highlights.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] text-slate-400">发布文章</p>
                  <ul className="space-y-1">
                    {m.posts.highlights.map((p) => (
                      <li key={p.slug} className="flex items-center justify-between gap-2">
                        <Link
                          href={`/posts/${p.slug}`}
                          className="truncate font-medium text-slate-700 hover:text-sky-600 dark:text-slate-200 dark:hover:text-sky-400"
                        >
                          {p.title}
                        </Link>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400">
                          {p.wordCount.toLocaleString("zh-CN")} 字
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {m.library.highlights.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] text-slate-400">阅读书目</p>
                  <div className="flex flex-wrap gap-1.5">
                    {m.library.highlights.map((b, i) => (
                      <Link
                        key={`${b.title}-${i}`}
                        href="/library"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1 text-slate-700 hover:border-sky-400 dark:border-white/10 dark:bg-slate-900/60 dark:text-slate-200"
                      >
                        <span>《{b.title}》</span>
                        <span className="text-[10px] text-slate-400">
                          {b.status === "done" ? "读完" : "在读"}
                        </span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {(m.watch.highlights.length > 0 || m.games.highlights.length > 0) && (
                <div>
                  <p className="mb-1.5 text-[11px] text-slate-400">视听与游历</p>
                  <div className="flex flex-wrap gap-1.5">
                    {m.watch.highlights.map((w, i) => (
                      <Link
                        key={`w-${w.title}-${i}`}
                        href="/watch"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1 text-slate-700 hover:border-sky-400 dark:border-white/10 dark:bg-slate-900/60 dark:text-slate-200"
                      >
                        <span>{w.title}</span>
                        <span className="text-[10px] text-slate-400">
                          {w.status === "done" ? "看完" : w.progress || "在看"}
                        </span>
                      </Link>
                    ))}
                    {m.games.highlights.map((g, i) => (
                      <Link
                        key={`g-${g.title}-${i}`}
                        href="/games"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1 text-slate-700 hover:border-sky-400 dark:border-white/10 dark:bg-slate-900/60 dark:text-slate-200"
                      >
                        <span>{g.title}</span>
                        <span className="text-[10px] text-slate-400">{g.hours}h</span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {m.posts.highlights.length === 0 &&
                m.library.highlights.length === 0 &&
                m.watch.highlights.length === 0 &&
                m.games.highlights.length === 0 && (
                  <p className="py-4 text-center text-slate-400">
                    本周期尚无具名作品更新记录
                  </p>
                )}
            </div>
          </div>
        </div>
      </article>
    </div>
  );
}

function MetricCard({
  icon,
  label,
  primary,
  secondary,
}: {
  icon: React.ReactNode;
  label: string;
  primary: string;
  secondary: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-200/70 bg-white/65 p-3.5 transition hover:border-slate-300 dark:border-white/10 dark:bg-slate-800/45">
      <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
        {icon}
        <span>{label}</span>
      </div>
      <p className="mt-2 text-xl font-bold tabular-nums text-slate-900 dark:text-white">
        {primary}
      </p>
      <p className="mt-0.5 truncate text-[11px] text-slate-400 tabular-nums">
        {secondary}
      </p>
    </div>
  );
}
