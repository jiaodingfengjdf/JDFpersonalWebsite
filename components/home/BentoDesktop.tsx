"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowUpRight,
  BookOpen,
  Compass,
  Eye,
  EyeOff,
  FileText,
  GripVertical,
  LayoutGrid,
  MessageSquare,
  Music2,
  Save,
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";
import SearchBar from "@/components/ui/SearchBar";
import ProfileCard from "@/components/home/ProfileCard";
import HomePulse from "@/components/home/HomePulse";
import FadeIn from "@/components/ui/FadeIn";
import LazyMount from "@/components/ui/LazyMount";
import { useMusic } from "@/components/providers/MusicProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { formatRelativeTime } from "@/lib/format";
import {
  BENTO_HOME_CONFIG_DESCRIPTION,
  BENTO_HOME_CONFIG_KEY,
  BENTO_PRESETS,
  BENTO_PRESET_IDS,
  BENTO_SPANS,
  BENTO_SPAN_META,
  createBentoPresetLayout,
  reorderBentoCards,
  toggleBentoCardVisibility,
  updateBentoCardSpan,
  type BentoCardItem,
  type BentoHomeLayout,
  type BentoModuleId,
  type BentoPresetId,
  type BentoSpan,
} from "@/lib/bento-home";

const CloudPlayer = dynamic(() => import("@/components/music/CloudPlayer"), {
  ssr: false,
});
const LyricBar = dynamic(() => import("@/components/music/LyricBar"), {
  ssr: false,
});
const LatestPostsCarousel = dynamic(
  () => import("@/components/home/LatestPostsCarousel"),
  { ssr: false },
);
const LatestChatterCarousel = dynamic(
  () => import("@/components/home/LatestChatterCarousel"),
  { ssr: false },
);
const PhotoWallPreview = dynamic(
  () => import("@/components/home/PhotoWallPreview"),
  { ssr: false },
);
const SiteDashboard = dynamic(
  () => import("@/components/widgets/SiteDashboard"),
  { ssr: false },
);

export interface HomeActivityPost {
  id: number;
  title: string;
  slug: string;
  category: string;
  readingTime: number;
  publishedAt: string | null;
  createdAt: string;
  views: number;
}

export interface HomeActivityMoment {
  id: number;
  content: string;
  mood: string;
  createdAt: string;
  likes: number;
}

export interface HomePulseSummary {
  newsCount: number;
  latestNewsTitle: string | null;
  nbaGameCount: number;
  nbaLiveCount: number;
  marketHighlight: string | null;
  collectionCount: number;
}

export interface BentoDesktopProps {
  initialLayout: BentoHomeLayout;
  postCount: number;
  chatterCount: number;
  photoCount: number;
  recentPosts?: HomeActivityPost[];
  recentMoments?: HomeActivityMoment[];
  pulseSummary?: HomePulseSummary;
}

function ActivityOverviewCard({
  span,
  postCount,
  chatterCount,
  photoCount,
  recentPosts,
  recentMoments,
  pulseSummary,
}: {
  span: BentoSpan;
  postCount: number;
  chatterCount: number;
  photoCount: number;
  recentPosts: HomeActivityPost[];
  recentMoments: HomeActivityMoment[];
  pulseSummary?: HomePulseSummary;
}) {
  const latestPost = recentPosts[0] ?? null;
  const latestMoment = recentMoments[0] ?? null;
  const totalFootprints = postCount + chatterCount + photoCount;
  const wideGrid = span === "lg" || span === "full";

  const latestActivityTime =
    latestPost?.publishedAt ||
    latestPost?.createdAt ||
    latestMoment?.createdAt ||
    null;

  const quickPortals = [
    {
      href: "/posts",
      label: "长文专栏",
      meta: `${postCount} 篇沉淀`,
      icon: FileText,
    },
    {
      href: "/moments",
      label: "日常说说",
      meta: `${chatterCount} 条快贴`,
      icon: MessageSquare,
    },
    {
      href: "/market",
      label: "投研行情",
      meta: pulseSummary?.marketHighlight || "自选看板",
      icon: TrendingUp,
    },
    {
      href: "/library",
      label: "数字书房",
      meta:
        pulseSummary && pulseSummary.collectionCount > 0
          ? `${pulseSummary.collectionCount} 项在读/收藏`
          : "沉浸书架",
      icon: BookOpen,
    },
  ] as const;

  return (
    <section
      aria-label="创作与生活脉络概览"
      className="flex h-full min-h-[220px] w-full flex-col justify-between rounded-3xl border border-white/40 bg-white/45 p-4 sm:p-5 shadow-xl backdrop-blur-md transition-colors dark:border-white/10 dark:bg-slate-800/45"
    >
      {/* 顶栏 */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:bg-sky-400/15 dark:text-sky-400">
            <Compass className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm sm:text-base font-bold text-slate-800 dark:text-slate-100">
              创作与生活脉络
            </h2>
          </div>
        </div>

        <span className="shrink-0 rounded-full border border-white/45 bg-white/55 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:border-white/10 dark:bg-slate-900/55 dark:text-slate-300">
          {latestActivityTime
            ? `更新于 ${formatRelativeTime(latestActivityTime)}`
            : `累计 ${totalFootprints} 项记录`}
        </span>
      </div>

      {/* 近期创作切片 */}
      <div className="mb-3.5 space-y-2">
        {latestPost ? (
          <Link
            href={`/posts/${latestPost.slug}`}
            className="group flex items-center justify-between gap-2.5 rounded-2xl border border-white/50 bg-white/60 px-3 py-2 text-xs transition-colors hover:bg-white/85 dark:border-white/10 dark:bg-slate-900/55 dark:hover:bg-slate-900/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 rounded-md bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300">
                新作
              </span>
              <span className="truncate font-semibold text-slate-800 group-hover:text-sky-600 dark:text-slate-100 dark:group-hover:text-sky-300">
                {latestPost.title}
              </span>
            </div>
            <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500">
              {latestPost.readingTime > 0
                ? `${latestPost.readingTime} 分钟`
                : formatRelativeTime(
                    latestPost.publishedAt || latestPost.createdAt,
                  )}
            </span>
          </Link>
        ) : (
          <Link
            href="/posts"
            className="flex items-center justify-between rounded-2xl border border-white/50 bg-white/60 px-3 py-2 text-xs text-slate-500 hover:text-sky-600 dark:border-white/10 dark:bg-slate-900/55 dark:text-slate-400"
          >
            <span>前往长文专栏浏览全部技术与思考沉淀</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </Link>
        )}

        {latestMoment ? (
          <Link
            href={`/moments?onlyView=${latestMoment.id}`}
            className="group flex items-center justify-between gap-2.5 rounded-2xl border border-white/50 bg-white/60 px-3 py-2 text-xs transition-colors hover:bg-white/85 dark:border-white/10 dark:bg-slate-900/55 dark:hover:bg-slate-900/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300">
                {latestMoment.mood || "随笔"}
              </span>
              <span className="truncate text-slate-700 group-hover:text-sky-600 dark:text-slate-200 dark:group-hover:text-sky-300">
                {latestMoment.content}
              </span>
            </div>
            <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500">
              {formatRelativeTime(latestMoment.createdAt)}
            </span>
          </Link>
        ) : (
          <Link
            href="/moments"
            className="flex items-center justify-between rounded-2xl border border-white/50 bg-white/60 px-3 py-2 text-xs text-slate-500 hover:text-sky-600 dark:border-white/10 dark:bg-slate-900/55 dark:text-slate-400"
          >
            <span>记录日常吉光片羽 · 查看说说动态</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </Link>
        )}
      </div>

      {/* 四向快捷直达矩阵 */}
      <div
        className={`grid gap-2 ${
          wideGrid ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-2"
        }`}
      >
        {quickPortals.map((portal) => {
          const Icon = portal.icon;
          return (
            <Link
              key={portal.href}
              href={portal.href}
              className="group flex items-center justify-between gap-2 rounded-2xl border border-white/45 bg-white/55 px-3 py-2 transition-all hover:-translate-y-0.5 hover:bg-white/85 dark:border-white/10 dark:bg-slate-900/50 dark:hover:bg-slate-800/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 group-hover:text-sky-600 dark:text-slate-100 dark:group-hover:text-sky-300">
                  <Icon
                    className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400"
                    aria-hidden="true"
                  />
                  <span className="truncate">{portal.label}</span>
                </div>
                <div className="mt-0.5 truncate text-[10px] text-slate-500 dark:text-slate-400">
                  {portal.meta}
                </div>
              </div>
              <ArrowUpRight
                className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-sky-500"
                aria-hidden="true"
              />
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function SortableBentoCard({
  item,
  visibleCount,
  onSpanChange,
  onToggleVisible,
  children,
}: {
  item: BentoCardItem;
  visibleCount: number;
  onSpanChange: (id: BentoModuleId, span: BentoSpan) => void;
  onToggleVisible: (id: BentoModuleId) => void;
  children: ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 40 : undefined,
  };

  const spanMeta = BENTO_SPAN_META[item.span];
  const isLastVisible = item.visible && visibleCount <= 1;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`${spanMeta.gridClass} flex w-full flex-col rounded-3xl border-2 p-2 transition-colors ${
        isDragging
          ? "border-sky-500 bg-sky-500/10 shadow-2xl ring-2 ring-sky-400/40"
          : item.visible
            ? "border-sky-500/35 bg-white/30 dark:border-sky-400/30 dark:bg-slate-900/35"
            : "border-dashed border-slate-300/80 bg-slate-100/35 dark:border-slate-700 dark:bg-slate-900/25"
      }`}
    >
      {/* 卡片编排控制条 */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 rounded-2xl border border-white/50 bg-white/85 px-2.5 py-1.5 shadow-xs backdrop-blur-md dark:border-white/10 dark:bg-slate-900/85">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`拖拽排序 ${item.title}`}
            title="按住拖拽调整顺序"
            className="flex h-6 w-6 shrink-0 cursor-grab items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 active:cursor-grabbing dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="truncate text-xs font-bold text-slate-800 dark:text-slate-100">
            {item.title}
          </span>
          {!item.visible && (
            <span className="shrink-0 rounded-md bg-slate-200/90 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
              已隐藏
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <div
            role="group"
            aria-label={`${item.title} 栅格宽度`}
            className="flex items-center rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800"
          >
            {BENTO_SPANS.map((sp) => {
              const meta = BENTO_SPAN_META[sp];
              const active = item.span === sp;
              return (
                <button
                  key={sp}
                  type="button"
                  onClick={() => onSpanChange(item.id, sp)}
                  title={meta.label}
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? "bg-sky-500 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                  }`}
                >
                  {meta.shortLabel}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => onToggleVisible(item.id)}
            disabled={isLastVisible}
            title={
              isLastVisible
                ? "至少保留一个可见模块"
                : item.visible
                  ? "在访客首页隐藏此模块"
                  : "在访客首页显示此模块"
            }
            aria-label={item.visible ? `隐藏 ${item.title}` : `显示 ${item.title}`}
            className={`flex h-6 w-6 items-center justify-center rounded-lg border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
              item.visible
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                : "border-slate-300/70 bg-slate-200/60 text-slate-500 hover:text-slate-800 dark:border-white/10 dark:bg-slate-800 dark:text-slate-400"
            }`}
          >
            {item.visible ? (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* 模块预览主体（编辑态屏蔽内部跳转点击，防止拖拽误触离站） */}
      <div
        className={`pointer-events-none flex-1 select-none transition-opacity ${
          item.visible ? "opacity-100" : "opacity-45 grayscale-[30%]"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

export default function BentoDesktop({
  initialLayout,
  postCount,
  chatterCount,
  photoCount,
  recentPosts = [],
  recentMoments = [],
  pulseSummary,
}: BentoDesktopProps) {
  const { addToast } = useToast();
  const { currentSong, isLoading: isMusicLoading } = useMusic();

  const [isAdmin, setIsAdmin] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [savedLayout, setSavedLayout] = useState<BentoHomeLayout>(initialLayout);
  const [draftLayout, setDraftLayout] = useState<BentoHomeLayout>(initialLayout);
  const [saving, setSaving] = useState(false);

  // 客户端挂载后识别站长登录态；未登录访客绝不展示任何编排入口
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/session", { signal: controller.signal, cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: unknown) => {
        if (controller.signal.aborted) return;
        const session = payload as { isAdmin?: boolean } | null;
        setIsAdmin(Boolean(session?.isAdmin));
      })
      .catch(() => {
        // 网络异常时保持访客只读态
      });
    return () => controller.abort();
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setDraftLayout((prev) =>
      reorderBentoCards(
        prev,
        active.id as BentoModuleId,
        over.id as BentoModuleId,
      ),
    );
  }, []);

  const handleSpanChange = useCallback((id: BentoModuleId, span: BentoSpan) => {
    setDraftLayout((prev) => updateBentoCardSpan(prev, id, span));
  }, []);

  const handleToggleVisible = useCallback((id: BentoModuleId) => {
    setDraftLayout((prev) => toggleBentoCardVisibility(prev, id));
  }, []);

  const handleApplyPreset = useCallback((presetId: BentoPresetId) => {
    setDraftLayout(createBentoPresetLayout(presetId));
  }, []);

  const handleEnterEdit = () => {
    setDraftLayout(savedLayout);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setDraftLayout(savedLayout);
    setIsEditing(false);
  };

  const handleSaveOnline = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const response = await fetch(
        `/api/admin/site-config/${BENTO_HOME_CONFIG_KEY}`,
        {
          method: "PUT",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            value: JSON.stringify(draftLayout),
            description: BENTO_HOME_CONFIG_DESCRIPTION,
          }),
        },
      );
      if (!response.ok) {
        const err = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(err?.error?.message || "保存布局失败");
      }
      setSavedLayout(draftLayout);
      setIsEditing(false);
      addToast("success", "首页 Bento 编排已保存到云端并向全站访客生效");
    } catch (error) {
      addToast(
        "error",
        error instanceof Error ? error.message : "保存桌面布局失败",
      );
    } finally {
      setSaving(false);
    }
  };

  function renderModuleContent(
    item: BentoCardItem,
    inEditor: boolean,
  ): ReactNode {
    switch (item.id) {
      case "search":
        return (
          <div className="w-full [&>div]:mb-1 md:[&>div]:mb-2">
            <SearchBar />
          </div>
        );

      case "profile":
        return (
          <ProfileCard
            postCount={postCount}
            chatterCount={chatterCount}
            photoCount={photoCount}
          />
        );

      case "music":
        return <CloudPlayer />;

      case "lyric":
        if (inEditor && !currentSong) {
          return (
            <div className="flex h-16 w-full items-center justify-center gap-2 rounded-3xl border border-white/15 bg-slate-900/80 px-5 text-xs font-medium text-slate-300 shadow-xl backdrop-blur-xl dark:bg-slate-950/85">
              <Music2 className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>实时歌词条（歌单加载并播放时自动呈现声波与打字机歌词）</span>
            </div>
          );
        }
        return inEditor ? (
          <LyricBar />
        ) : (
          <LazyMount minHeight={48}>
            <LyricBar />
          </LazyMount>
        );

      case "pulse":
        return <HomePulse />;

      case "photos":
        return inEditor ? (
          <PhotoWallPreview />
        ) : (
          <LazyMount className="h-full" minHeight={320}>
            <PhotoWallPreview />
          </LazyMount>
        );

      case "posts":
        return inEditor ? (
          <LatestPostsCarousel />
        ) : (
          <LazyMount className="h-full" minHeight={260}>
            <LatestPostsCarousel />
          </LazyMount>
        );

      case "moments":
        return inEditor ? (
          <LatestChatterCarousel />
        ) : (
          <LazyMount className="h-full" minHeight={220}>
            <LatestChatterCarousel />
          </LazyMount>
        );

      case "activity":
        return (
          <ActivityOverviewCard
            span={item.span}
            postCount={postCount}
            chatterCount={chatterCount}
            photoCount={photoCount}
            recentPosts={recentPosts}
            recentMoments={recentMoments}
            pulseSummary={pulseSummary}
          />
        );

      case "dashboard":
        return inEditor ? (
          <SiteDashboard />
        ) : (
          <LazyMount minHeight={80}>
            <SiteDashboard />
          </LazyMount>
        );
    }
  }

  const visibleSavedItems = savedLayout.items.filter((item) => item.visible);
  const draftVisibleCount = draftLayout.items.filter((item) => item.visible).length;

  return (
    <div className="w-full">
      {/* 仅已登录站长可见的右上角克制编排入口 / 编排工作台 */}
      {isAdmin && !isEditing && (
        <div className="mb-3 flex justify-end">
          <button
            type="button"
            onClick={handleEnterEdit}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/50 bg-white/55 px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-sm backdrop-blur-md transition-all hover:-translate-y-0.5 hover:bg-white/85 hover:text-sky-600 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-sky-300 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <LayoutGrid className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
            <span>编排桌面</span>
          </button>
        </div>
      )}

      {isAdmin && isEditing && (
        <section
          aria-label="首页 Bento 桌面编排工具栏"
          className="mb-5 rounded-3xl border border-sky-500/35 bg-white/88 p-4 shadow-2xl backdrop-blur-xl dark:border-sky-400/25 dark:bg-slate-900/90"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
                  <Sparkles className="h-4 w-4 text-sky-500" aria-hidden="true" />
                  站长桌面编排
                </span>
                <span className="rounded-full bg-sky-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300">
                  已启用 {draftVisibleCount} / {draftLayout.items.length} 个模块
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                拖拽卡片左上角手柄调整顺序，切换 4/6/8/12 列跨度或显隐；点击「保存到线上」后对全体访客固定生效。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* 一键套用 3 套预设 */}
              <div
                role="group"
                aria-label="桌面预设方案"
                className="flex items-center gap-1 rounded-xl border border-slate-200/80 bg-slate-100/80 p-1 dark:border-white/10 dark:bg-slate-800/80"
              >
                {BENTO_PRESET_IDS.map((pid) => {
                  const preset = BENTO_PRESETS[pid];
                  const active = draftLayout.preset === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => handleApplyPreset(pid)}
                      title={preset.tagline}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                        active
                          ? "bg-white text-sky-600 shadow-xs dark:bg-slate-700 dark:text-sky-300"
                          : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                      }`}
                    >
                      {preset.name}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={handleCancelEdit}
                disabled={saving}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>取消</span>
              </button>

              <button
                type="button"
                onClick={handleSaveOnline}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-sky-500 disabled:opacity-60 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{saving ? "保存中…" : "保存到线上"}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 桌面主体：站长编辑态 vs 访客纯享固定态 */}
      {isAdmin && isEditing ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={draftLayout.items.map((item) => item.id)}
            strategy={rectSortingStrategy}
          >
            <main className="grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-6 w-full items-stretch">
              {draftLayout.items.map((item) => (
                <SortableBentoCard
                  key={item.id}
                  item={item}
                  visibleCount={draftVisibleCount}
                  onSpanChange={handleSpanChange}
                  onToggleVisible={handleToggleVisible}
                >
                  {renderModuleContent(item, true)}
                </SortableBentoCard>
              ))}
            </main>
          </SortableContext>
        </DndContext>
      ) : (
        <main className="grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-6 w-full items-stretch">
          {visibleSavedItems.map((item, idx) => {
            // 当歌单加载完毕且无歌曲时，自动跳过空的歌词条占位，避免产生多余行间距
            if (item.id === "lyric" && !isMusicLoading && !currentSong) {
              return null;
            }
            const spanMeta = BENTO_SPAN_META[item.span];
            const isAboveFold = idx <= 2;

            return (
              <FadeIn
                key={item.id}
                immediate={isAboveFold}
                delay={isAboveFold ? 0 : Math.min(0.24, idx * 0.04)}
                className={`${spanMeta.gridClass} flex w-full flex-col`}
              >
                <div className="h-full w-full">
                  {renderModuleContent(item, false)}
                </div>
              </FadeIn>
            );
          })}
        </main>
      )}
    </div>
  );
}
