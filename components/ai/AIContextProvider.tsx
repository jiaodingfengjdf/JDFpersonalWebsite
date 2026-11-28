"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { Sparkles } from "lucide-react";

export const OPEN_AI_COPILOT_EVENT = "open-ai-copilot";

export interface AIPageContext {
  pageType: string;
  title: string;
  path: string;
  selection?: string;
  summary?: string;
  meta?: Record<string, unknown>;
}

export interface OpenCopilotOptions {
  prompt?: string;
  autoSend?: boolean;
  quote?: string;
  toggle?: boolean;
}

export interface CopilotPendingIntent {
  id: number;
  prompt?: string;
  autoSend?: boolean;
  quote?: string;
}

export interface AIContextValue {
  isAdmin: boolean;
  isOpen: boolean;
  pageContext: AIPageContext;
  setPageContext: (
    patch: Partial<AIPageContext> | ((prev: AIPageContext) => Partial<AIPageContext>),
  ) => void;
  openCopilot: (options?: OpenCopilotOptions) => void;
  closeCopilot: () => void;
  toggleCopilot: () => void;
  clearSelection: () => void;
  pendingIntent: CopilotPendingIntent | null;
  consumeIntent: (id: number) => void;
}

const CopilotDrawer = dynamic(() => import("./CopilotDrawer"), {
  ssr: false,
});

function deriveDefaultPageContext(pathname: string): AIPageContext {
  const path = pathname || "/";
  if (path === "/") {
    return { pageType: "home", title: "站点首页", path };
  }
  if (path.startsWith("/ledger")) {
    return { pageType: "ledger", title: "个人收支账本", path };
  }
  if (path.startsWith("/market")) {
    return { pageType: "market", title: "金融行情与持仓", path };
  }
  if (path === "/posts") {
    return { pageType: "posts_list", title: "文章专栏列表", path };
  }
  if (path.startsWith("/posts/")) {
    return { pageType: "post", title: "文章详情阅读", path };
  }
  if (path.startsWith("/moments")) {
    return { pageType: "moments", title: "日常说说动态", path };
  }
  if (path.startsWith("/library")) {
    return { pageType: "library", title: "书架与阅读记录", path };
  }
  if (path.startsWith("/bookmark")) {
    return { pageType: "bookmark", title: "书签与灵感收藏", path };
  }
  if (path.startsWith("/projects")) {
    return { pageType: "projects", title: "个人项目作品", path };
  }
  if (path.startsWith("/news")) {
    return { pageType: "news", title: "RSS 订阅聚合", path };
  }
  if (path.startsWith("/admin/posts")) {
    return { pageType: "admin", title: "管理后台 · 文章与草稿", path };
  }
  if (path.startsWith("/admin/ledger")) {
    return { pageType: "admin", title: "管理后台 · 账本控制台", path };
  }
  if (path.startsWith("/admin/market")) {
    return { pageType: "admin", title: "管理后台 · 行情自选", path };
  }
  if (path.startsWith("/admin")) {
    return { pageType: "admin", title: "站点管理后台", path };
  }
  return { pageType: "general", title: path, path };
}

const FALLBACK_CONTEXT: AIContextValue = {
  isAdmin: false,
  isOpen: false,
  pageContext: { pageType: "general", title: "", path: "/" },
  setPageContext: () => {},
  openCopilot: (options) => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(OPEN_AI_COPILOT_EVENT, { detail: options }));
    }
  },
  closeCopilot: () => {},
  toggleCopilot: () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(OPEN_AI_COPILOT_EVENT, { detail: { toggle: true } }),
      );
    }
  },
  clearSelection: () => {},
  pendingIntent: null,
  consumeIntent: () => {},
};

const AIContext = createContext<AIContextValue>(FALLBACK_CONTEXT);

export function AIContextProvider({
  children,
  initialIsAdmin,
}: {
  children: ReactNode;
  initialIsAdmin?: boolean;
}) {
  const pathname = usePathname() || "/";
  const [fetchedIsAdmin, setFetchedIsAdmin] = useState(false);
  const isAdmin = initialIsAdmin ?? fetchedIsAdmin;

  const [isOpen, setIsOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);

  // 按 pathname 作用域隔离页面上下文，路由切换时自动派生新页面默认值且绝不覆盖子组件注册的上下文
  const [scopedPatch, setScopedPatch] = useState<{
    forPath: string;
    data: Partial<AIPageContext>;
  } | null>(null);

  const [scopedSelection, setScopedSelection] = useState<{
    forPath: string;
    text: string;
  } | null>(null);

  const [pendingIntent, setPendingIntent] = useState<CopilotPendingIntent | null>(null);
  const intentIdRef = useRef(0);

  // 仅当外部未显式传入 initialIsAdmin 时向 /api/auth/session 静默核验管理员会话
  useEffect(() => {
    if (initialIsAdmin !== undefined) return;
    const controller = new AbortController();
    fetch("/api/auth/session", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: unknown) => {
        if (controller.signal.aborted) return;
        const session = payload as { isAdmin?: boolean } | null;
        setFetchedIsAdmin(Boolean(session?.isAdmin));
      })
      .catch(() => {
        // 网络异常默认按访客态处理，保持零打扰
      });
    return () => controller.abort();
  }, [initialIsAdmin]);

  const baseContext = useMemo(() => deriveDefaultPageContext(pathname), [pathname]);

  const pageContext = useMemo<AIPageContext>(() => {
    const activePatch = scopedPatch?.forPath === pathname ? scopedPatch.data : null;
    const activeQuote =
      scopedSelection?.forPath === pathname && scopedSelection.text
        ? scopedSelection.text
        : activePatch?.selection;

    return {
      ...baseContext,
      ...(activePatch ?? {}),
      path: pathname,
      selection: activeQuote || undefined,
    };
  }, [baseContext, scopedPatch, scopedSelection, pathname]);

  const setPageContext = useCallback(
    (
      patch: Partial<AIPageContext> | ((prev: AIPageContext) => Partial<AIPageContext>),
    ) => {
      setScopedPatch((prev) => {
        const currentBase = deriveDefaultPageContext(pathname);
        const prevMerged: AIPageContext =
          prev?.forPath === pathname
            ? { ...currentBase, ...prev.data, path: pathname }
            : currentBase;
        const resolved = typeof patch === "function" ? patch(prevMerged) : patch;
        return {
          forPath: pathname,
          data:
            prev?.forPath === pathname
              ? { ...prev.data, ...resolved }
              : { ...resolved },
        };
      });
    },
    [pathname],
  );

  const clearSelection = useCallback(() => {
    setScopedSelection(null);
    setScopedPatch((prev) => {
      if (!prev || prev.forPath !== pathname || !prev.data.selection) return prev;
      return {
        forPath: pathname,
        data: { ...prev.data, selection: undefined },
      };
    });
  }, [pathname]);

  const openCopilot = useCallback(
    (options?: OpenCopilotOptions) => {
      if (!isAdmin) return;
      setHasOpened(true);
      setIsOpen(true);

      if (options?.quote !== undefined) {
        const trimmedQuote = options.quote.trim();
        setScopedSelection(
          trimmedQuote ? { forPath: pathname, text: trimmedQuote } : null,
        );
      }

      if (options?.prompt !== undefined || options?.autoSend || options?.quote) {
        intentIdRef.current += 1;
        setPendingIntent({
          id: intentIdRef.current,
          prompt: options.prompt,
          autoSend: options.autoSend,
          quote: options.quote?.trim() || undefined,
        });
      }
    },
    [isAdmin, pathname],
  );

  const closeCopilot = useCallback(() => {
    setIsOpen(false);
  }, []);

  const toggleCopilot = useCallback(() => {
    if (!isAdmin) return;
    setIsOpen((prev) => {
      const next = !prev;
      if (next) setHasOpened(true);
      return next;
    });
  }, [isAdmin]);

  const consumeIntent = useCallback((id: number) => {
    setPendingIntent((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  // 全局 Ctrl+J / Meta+J 快捷键与 open-ai-copilot 自定义事件（严格仅限管理员生效）
  useEffect(() => {
    if (!isAdmin) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "j"
      ) {
        event.preventDefault();
        toggleCopilot();
      }
    };

    const handleCustomOpen = (event: Event) => {
      const custom = event as CustomEvent<OpenCopilotOptions | undefined>;
      const detail = custom.detail;
      if (detail?.toggle) {
        toggleCopilot();
        return;
      }
      openCopilot(detail);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener(OPEN_AI_COPILOT_EVENT, handleCustomOpen);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(OPEN_AI_COPILOT_EVENT, handleCustomOpen);
    };
  }, [isAdmin, openCopilot, toggleCopilot]);

  const contextValue = useMemo<AIContextValue>(
    () => ({
      isAdmin,
      isOpen: isAdmin && isOpen,
      pageContext,
      setPageContext,
      openCopilot,
      closeCopilot,
      toggleCopilot,
      clearSelection,
      pendingIntent,
      consumeIntent,
    }),
    [
      isAdmin,
      isOpen,
      pageContext,
      setPageContext,
      openCopilot,
      closeCopilot,
      toggleCopilot,
      clearSelection,
      pendingIntent,
      consumeIntent,
    ],
  );

  return (
    <AIContext.Provider value={contextValue}>
      {children}
      {isAdmin && (isOpen || hasOpened) ? <CopilotDrawer /> : null}
    </AIContext.Provider>
  );
}

export function useAIContext(): AIContextValue {
  return useContext(AIContext);
}

/**
 * 供管理后台顶栏或站点导航复用的极简 AI 副驾唤醒按钮（非管理员自动隐藏）。
 */
export function CopilotTriggerButton({ className = "" }: { className?: string }) {
  const { isAdmin, isOpen, toggleCopilot } = useAIContext();

  if (!isAdmin) return null;

  return (
    <button
      type="button"
      onClick={toggleCopilot}
      aria-expanded={isOpen}
      aria-label="切换私人 AI 副驾抽屉 (Ctrl+J)"
      className={`inline-flex items-center gap-1.5 rounded-xl border border-sky-500/25 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-700 transition hover:border-sky-500/45 hover:bg-sky-500/18 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300 dark:hover:bg-sky-400/20 cursor-pointer ${className}`}
    >
      <Sparkles className="h-3.5 w-3.5 shrink-0" />
      <span>AI 副驾</span>
      <kbd className="hidden rounded bg-white/70 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-500 sm:inline-block dark:bg-slate-800/80 dark:text-slate-400">
        Ctrl+J
      </kbd>
    </button>
  );
}
