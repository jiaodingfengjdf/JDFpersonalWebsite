"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  Headphones,
  Loader2,
  MessageSquareQuote,
  Pause,
  Play,
  Sparkles,
  Square,
  Volume2,
} from "lucide-react";
import { useAIContext } from "./AIContextProvider";

export interface PostInlineAIMeta {
  id: number;
  slug: string;
  title: string;
  description?: string | null;
  category?: string | null;
  tags?: string[];
  word_count?: number;
}

interface SelectionToolbarState {
  text: string;
  left: number;
  top: number;
  placeBelow: boolean;
}

type SpeechEngine = "native" | "cloud";
type SpeechStatus = "idle" | "loading" | "playing" | "paused";

/** 将文章 HTML 安全还原为适合分段朗读与 AI 上下文注入的纯文本。 */
function extractPlainTextFromHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<pre[\s\S]*?<\/pre>/gi, "（代码片段略）")
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|blockquote|tr)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 将长文切分为自然句段（每段约 120~200 字），避免浏览器原生朗读长文本卡顿中断。 */
function splitIntoSpeechSegments(title: string, body: string): string[] {
  const full = `${title}。\n${body}`.trim();
  const rawParagraphs = full
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const segments: string[] = [];
  for (const para of rawParagraphs) {
    if (para.length <= 180) {
      segments.push(para);
      continue;
    }
    const sentences = para.split(/(?<=[。！？!?；;\n])/);
    let bucket = "";
    for (const sentence of sentences) {
      if ((bucket + sentence).length > 180 && bucket) {
        segments.push(bucket.trim());
        bucket = sentence;
      } else {
        bucket += sentence;
      }
    }
    if (bucket.trim()) {
      segments.push(bucket.trim());
    }
  }
  return segments.length > 0 ? segments : [title];
}

export default function PostInlineAI({
  post,
  contentHtml,
  contentRef,
}: {
  post: PostInlineAIMeta;
  contentHtml: string;
  contentRef: RefObject<HTMLDivElement | null>;
}) {
  const { isAdmin, setPageContext, openCopilot } = useAIContext();

  const [selectionBar, setSelectionBar] = useState<SelectionToolbarState | null>(null);
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>("idle");
  const [speechEngine, setSpeechEngine] = useState<SpeechEngine>("native");
  const [segmentIndex, setSegmentIndex] = useState(0);

  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsBlobUrlRef = useRef<string | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const activeRunRef = useRef(0);

  const plainText = useMemo(() => extractPlainTextFromHtml(contentHtml), [contentHtml]);
  const segments = useMemo(
    () => splitIntoSpeechSegments(post.title, plainText),
    [post.title, plainText],
  );

  // 向 AIContextProvider 上报当前文章元数据与正文摘录（仅管理员态生效）
  useEffect(() => {
    if (!isAdmin) return;
    setPageContext({
      pageType: "post",
      title: post.title,
      summary: post.description || plainText.slice(0, 260),
      meta: {
        postId: post.id,
        slug: post.slug,
        category: post.category ?? undefined,
        tags: post.tags ?? [],
        wordCount: post.word_count ?? plainText.length,
        articleExcerpt: plainText.slice(0, 3200),
      },
    });
  }, [
    isAdmin,
    post.id,
    post.slug,
    post.title,
    post.description,
    post.category,
    post.tags,
    post.word_count,
    plainText,
    setPageContext,
  ]);

  // 停止与释放全部语音资源
  const stopAllSpeech = useCallback(() => {
    activeRunRef.current += 1;
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current.src = "";
      ttsAudioRef.current = null;
    }
    if (ttsBlobUrlRef.current) {
      URL.revokeObjectURL(ttsBlobUrlRef.current);
      ttsBlobUrlRef.current = null;
    }
    setSpeechStatus("idle");
    setSegmentIndex(0);
  }, []);

  useEffect(() => {
    return () => {
      activeRunRef.current += 1;
      if (ttsAbortRef.current) ttsAbortRef.current.abort();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      if (ttsAudioRef.current) {
        ttsAudioRef.current.pause();
        ttsAudioRef.current.src = "";
      }
      if (ttsBlobUrlRef.current) {
        URL.revokeObjectURL(ttsBlobUrlRef.current);
      }
    };
  }, []);

  // 启动朗读前静音/暂停页面正在播放的背景音乐，避免双音源冲突
  const pauseBackgroundMusicIfPlaying = useCallback(() => {
    if (typeof document === "undefined") return;
    const audios = document.querySelectorAll("audio");
    audios.forEach((audioEl) => {
      if (audioEl !== ttsAudioRef.current && !audioEl.paused) {
        audioEl.pause();
      }
    });
    window.dispatchEvent(
      new CustomEvent("ai-article-tts-start", { detail: { slug: post.slug } }),
    );
  }, [post.slug]);

  const playOneSegment = useCallback(
    (text: string, engine: SpeechEngine, runId: number): Promise<"next" | "fallback" | "stop"> => {
      return new Promise((resolve) => {
        if (runId !== activeRunRef.current) {
          resolve("stop");
          return;
        }

        if (engine === "cloud") {
          setSpeechStatus("loading");
          const controller = new AbortController();
          ttsAbortRef.current = controller;

          fetch("/api/assistant/proxy/tts", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text,
              voice_id: "stella",
              format: "mp3",
              filter_markdown: true,
            }),
            signal: controller.signal,
          })
            .then((res) => {
              if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
              return res.blob();
            })
            .then((blob) => {
              if (runId !== activeRunRef.current) {
                resolve("stop");
                return;
              }
              if (ttsBlobUrlRef.current) {
                URL.revokeObjectURL(ttsBlobUrlRef.current);
              }
              const url = URL.createObjectURL(blob);
              ttsBlobUrlRef.current = url;

              const audio = new Audio(url);
              ttsAudioRef.current = audio;
              audio.onended = () => resolve("next");
              audio.onerror = () => resolve("fallback");
              setSpeechStatus("playing");
              audio.play().catch(() => resolve("fallback"));
            })
            .catch(() => {
              if (runId !== activeRunRef.current) {
                resolve("stop");
              } else {
                resolve("fallback");
              }
            });
          return;
        }

        if (typeof window === "undefined" || !("speechSynthesis" in window)) {
          resolve("stop");
          return;
        }

        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = "zh-CN";
        utterance.rate = 1.02;
        utterance.onend = () => resolve("next");
        utterance.onerror = () => resolve("stop");
        setSpeechStatus("playing");
        window.speechSynthesis.speak(utterance);
      });
    },
    [],
  );

  const runSpeechFrom = useCallback(
    async (startIndex: number, initialEngine: SpeechEngine, runId: number) => {
      let currentEngine = initialEngine;
      for (let idx = startIndex; idx < segments.length; idx += 1) {
        if (runId !== activeRunRef.current) return;
        setSegmentIndex(idx);
        let outcome = await playOneSegment(segments[idx], currentEngine, runId);
        if (runId !== activeRunRef.current) return;

        if (outcome === "fallback") {
          currentEngine = "native";
          setSpeechEngine("native");
          outcome = await playOneSegment(segments[idx], "native", runId);
          if (runId !== activeRunRef.current) return;
        }

        if (outcome === "stop") {
          stopAllSpeech();
          return;
        }
      }
      if (runId === activeRunRef.current) {
        stopAllSpeech();
      }
    },
    [playOneSegment, segments, stopAllSpeech],
  );

  const handleTogglePlayPause = () => {
    if (speechStatus === "idle") {
      pauseBackgroundMusicIfPlaying();
      activeRunRef.current += 1;
      const runId = activeRunRef.current;
      void runSpeechFrom(0, speechEngine, runId);
      return;
    }

    if (speechStatus === "playing") {
      if (ttsAudioRef.current) {
        ttsAudioRef.current.pause();
      } else if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.pause();
      }
      setSpeechStatus("paused");
      return;
    }

    if (speechStatus === "paused") {
      pauseBackgroundMusicIfPlaying();
      if (ttsAudioRef.current) {
        void ttsAudioRef.current.play();
      } else if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.resume();
      }
      setSpeechStatus("playing");
    }
  };

  const handleSwitchEngine = () => {
    const nextEngine: SpeechEngine = speechEngine === "native" ? "cloud" : "native";
    setSpeechEngine(nextEngine);
    if (speechStatus === "playing" || speechStatus === "paused") {
      const currentIdx = segmentIndex;
      activeRunRef.current += 1;
      const runId = activeRunRef.current;
      if (ttsAbortRef.current) ttsAbortRef.current.abort();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      if (ttsAudioRef.current) {
        ttsAudioRef.current.pause();
        ttsAudioRef.current = null;
      }
      void runSpeechFrom(currentIdx, nextEngine, runId);
    }
  };

  // 正文区域划词监听（严格仅管理员态挂载，>= 6 个字符时弹出极简浮动条）
  useEffect(() => {
    if (!isAdmin) return;

    const evaluateSelection = () => {
      const container = contentRef.current;
      const sel = window.getSelection();
      if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionBar(null);
        return;
      }

      const rawText = sel.toString().trim();
      if (rawText.length < 6) {
        setSelectionBar(null);
        return;
      }

      const anchor = sel.anchorNode;
      const focus = sel.focusNode;
      if (!anchor || !focus || !container.contains(anchor) || !container.contains(focus)) {
        setSelectionBar(null);
        return;
      }

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelectionBar(null);
        return;
      }

      const toolbarHalfWidth = 104;
      const clampedLeft = Math.min(
        window.innerWidth - toolbarHalfWidth - 12,
        Math.max(toolbarHalfWidth + 12, rect.left + rect.width / 2),
      );
      const placeBelow = rect.top < 72;
      const top = placeBelow ? rect.bottom + 10 : rect.top - 10;

      setSelectionBar({
        text: rawText.slice(0, 1200),
        left: clampedLeft,
        top,
        placeBelow,
      });
    };

    const handlePointerUp = () => {
      window.setTimeout(evaluateSelection, 20);
    };

    const handleScrollOrResize = () => {
      setSelectionBar((prev) => (prev ? null : prev));
    };

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-post-ai-selection-bar]")) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectionBar(null);
      }
    };

    document.addEventListener("mouseup", handlePointerUp);
    document.addEventListener("keyup", handlePointerUp);
    document.addEventListener("touchend", handlePointerUp);
    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("scroll", handleScrollOrResize, { passive: true });
    window.addEventListener("resize", handleScrollOrResize);

    return () => {
      document.removeEventListener("mouseup", handlePointerUp);
      document.removeEventListener("keyup", handlePointerUp);
      document.removeEventListener("touchend", handlePointerUp);
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("scroll", handleScrollOrResize);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [isAdmin, contentRef]);

  if (!isAdmin) return null;

  const handleGuideSummary = () => {
    openCopilot({
      prompt:
        "请为当前文章生成一份结构化「AI 导读」：包含一句话核心主旨、3~5 个关键论点提炼，以及适合延伸阅读的思考点。",
      autoSend: true,
    });
  };

  const handleAskSelection = () => {
    if (!selectionBar) return;
    const text = selectionBar.text;
    setSelectionBar(null);
    window.getSelection()?.removeAllRanges();
    openCopilot({
      quote: text,
      prompt: "",
      autoSend: false,
    });
  };

  const handleExtractQuote = () => {
    if (!selectionBar) return;
    const text = selectionBar.text;
    setSelectionBar(null);
    window.getSelection()?.removeAllRanges();
    openCopilot({
      quote: text,
      prompt:
        "请将这段选中内容提炼润色为 2~3 条克制有质感的金句或站内「说说」分享文案，保留原文核心洞见。",
      autoSend: true,
    });
  };

  return (
    <>
      {/* 文章信息栏内联 AI 导读与分段听文章控制器 */}
      <div className="inline-flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleGuideSummary}
          className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-xs sm:text-sm font-medium text-sky-700 transition-all hover:border-sky-500/50 hover:bg-sky-500/18 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300 cursor-pointer"
        >
          <Sparkles className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          <span>AI 导读</span>
        </button>

        {speechStatus === "idle" ? (
          <button
            type="button"
            onClick={handleTogglePlayPause}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/70 bg-slate-100/70 px-3 py-1 text-xs sm:text-sm text-slate-600 transition-all hover:border-sky-400/50 hover:text-sky-600 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-300 dark:hover:text-sky-400 cursor-pointer"
          >
            <Headphones className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            <span>听文章</span>
          </button>
        ) : (
          <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/35 bg-white/90 px-2.5 py-1 text-xs text-slate-700 shadow-xs backdrop-blur-md dark:border-sky-400/30 dark:bg-slate-800/90 dark:text-slate-200">
            <Volume2 className="h-3.5 w-3.5 text-sky-500" />
            <span className="tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
              {segmentIndex + 1}/{segments.length}
            </span>
            <button
              type="button"
              onClick={handleTogglePlayPause}
              aria-label={speechStatus === "playing" ? "暂停朗读" : "继续朗读"}
              className="grid h-5 w-5 place-items-center rounded-full bg-sky-500/15 text-sky-600 hover:bg-sky-500/25 dark:text-sky-300 cursor-pointer"
            >
              {speechStatus === "loading" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : speechStatus === "playing" ? (
                <Pause className="h-3 w-3" />
              ) : (
                <Play className="h-3 w-3" />
              )}
            </button>
            <button
              type="button"
              onClick={stopAllSpeech}
              aria-label="停止朗读"
              className="grid h-5 w-5 place-items-center rounded-full text-slate-400 hover:bg-slate-500/15 hover:text-rose-500 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
            <button
              type="button"
              onClick={handleSwitchEngine}
              title="切换浏览器原生朗读 / AI 音色"
              className="rounded-full border border-slate-200/80 px-1.5 py-0.5 text-[10px] text-slate-500 hover:text-sky-600 dark:border-white/10 dark:text-slate-400 dark:hover:text-sky-300 cursor-pointer"
            >
              {speechEngine === "native" ? "原生" : "AI音色"}
            </button>
          </div>
        )}
      </div>

      {/* 划词浮动小工具条 */}
      {selectionBar &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            data-post-ai-selection-bar="true"
            style={{
              left: `${selectionBar.left}px`,
              top: `${selectionBar.top}px`,
              transform: selectionBar.placeBelow
                ? "translate(-50%, 0)"
                : "translate(-50%, -100%)",
            }}
            className="fixed z-[65] flex items-center gap-1 rounded-full border border-white/50 bg-white/95 px-2 py-1 shadow-xl backdrop-blur-xl dark:border-white/15 dark:bg-slate-900/95"
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleAskSelection}
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-sky-500/12 hover:text-sky-600 dark:text-slate-200 dark:hover:text-sky-300 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-sky-500" />
              <span>问 AI</span>
            </button>
            <span className="h-3.5 w-px bg-slate-200 dark:bg-white/10" aria-hidden="true" />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleExtractQuote}
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-sky-500/12 hover:text-sky-600 dark:text-slate-200 dark:hover:text-sky-300 cursor-pointer"
            >
              <MessageSquareQuote className="h-3.5 w-3.5 text-sky-500" />
              <span>提炼金句</span>
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}
