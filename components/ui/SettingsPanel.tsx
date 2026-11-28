"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Check, Eye, RotateCcw, Save, SlidersHorizontal, Sparkles, Type } from "lucide-react";
import { useBackground } from "@/components/providers/BackgroundProvider";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useThemePreset } from "@/components/providers/ThemePresetProvider";
import { useSiteSettings } from "@/components/providers/SiteSettingsProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { bypassImageOptimization } from "@/lib/image";
import {
  APPEARANCE_ACCENT_OPTIONS,
  APPEARANCE_CHANGE_EVENT,
  APPEARANCE_EYECARE_OPTIONS,
  APPEARANCE_FONT_OPTIONS,
  APPEARANCE_RADIUS_OPTIONS,
  APPEARANCE_SCALE_OPTIONS,
  APPEARANCE_SITE_CONFIG_DESCRIPTION,
  APPEARANCE_SITE_CONFIG_KEY,
  APPEARANCE_STORAGE_KEY,
  isSameAppearancePrefs,
  parseAppearancePrefs,
  readAppearancePrefs,
  readServerDefaultAppearancePrefs,
  resetAppearancePrefs,
  saveAppearancePrefs,
  setServerDefaultAppearanceOnDom,
  type AppearancePrefs,
} from "@/lib/appearance-prefs";

export default function SettingsPanel({ onClose: _onClose }: { onClose: () => void }) {
  const { bgImage, bgBlur, setBgImage, setBgBlur, images, useGradient } = useBackground();
  const { theme, mode, setMode } = useTheme();
  const { presets, active, presetId, setPresetId } = useThemePreset();
  const { appearance } = useSiteSettings();
  const { addToast } = useToast();

  const currentIndex = images.indexOf(bgImage);
  const [showGrid, setShowGrid] = useState(false);
  const [prefs, setPrefs] = useState<AppearancePrefs>(() => readAppearancePrefs());
  const [isAdmin, setIsAdmin] = useState(false);
  const [savingDefault, setSavingDefault] = useState(false);

  const hasImageBackground = !useGradient && images.length > 0 && Boolean(bgImage);
  const serverDefault = readServerDefaultAppearancePrefs();
  const hasCustomAppearance = !isSameAppearancePrefs(prefs, serverDefault);

  useEffect(() => {
    const onAppearanceChange = (event: Event) => {
      const detail = (event as CustomEvent<AppearancePrefs>).detail;
      setPrefs(detail ? parseAppearancePrefs(detail) : readAppearancePrefs());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === APPEARANCE_STORAGE_KEY || event.key === null) {
        setPrefs(readAppearancePrefs());
      }
    };
    window.addEventListener(APPEARANCE_CHANGE_EVENT, onAppearanceChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(APPEARANCE_CHANGE_EVENT, onAppearanceChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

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
        // 忽略网络错误，保持访客态
      });
    return () => controller.abort();
  }, []);

  function updatePref<K extends keyof AppearancePrefs>(
    key: K,
    value: AppearancePrefs[K],
  ) {
    const next = saveAppearancePrefs({ ...prefs, [key]: value });
    setPrefs(next);
  }

  function handleResetAppearance() {
    const restored = resetAppearancePrefs();
    setPrefs(restored);
    addToast("info", "已恢复默认外观偏好");
  }

  async function handleSaveSiteDefault() {
    if (savingDefault) return;
    setSavingDefault(true);
    try {
      const res = await fetch(
        `/api/admin/site-config/${APPEARANCE_SITE_CONFIG_KEY}`,
        {
          method: "PUT",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            value: JSON.stringify(prefs),
            description: APPEARANCE_SITE_CONFIG_DESCRIPTION,
          }),
        },
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(err?.error?.message || "保存失败");
      }
      setServerDefaultAppearanceOnDom(prefs);
      addToast("success", "已设为全站新访客默认外观");
    } catch (error) {
      addToast(
        "error",
        error instanceof Error ? error.message : "保存默认外观失败",
      );
    } finally {
      setSavingDefault(false);
    }
  }

  function prev() {
    if (images.length === 0) return;
    const idx = (currentIndex - 1 + images.length) % images.length;
    setBgImage(images[idx]);
  }

  function next() {
    if (images.length === 0) return;
    const idx = (currentIndex + 1) % images.length;
    setBgImage(images[idx]);
  }

  return (
    <div className="absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-5.5rem)] w-[min(22rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-2xl border border-white/50 bg-white/94 p-4 shadow-2xl backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/94">
      <div className="mb-3.5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-sky-500/12 text-sky-600 dark:bg-sky-400/15 dark:text-sky-400">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              外观工作台
            </h3>
          </div>
        </div>
        <span className="text-[11px] text-slate-400 dark:text-slate-500">
          实时预览 · 本地记忆
        </span>
      </div>

      {/* 主题预设与明暗模式 */}
      <div className="mb-4">
        <div className="mb-2 flex items-center justify-between">
          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            主题风格
          </label>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {presetId === null
              ? `站点默认${active ? ` · ${active.name}` : ""}`
              : "自定义"}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => setPresetId(null)}
            className={`relative h-11 overflow-hidden rounded-lg border text-[11px] font-medium transition-all cursor-pointer ${
              presetId === null
                ? "border-sky-500 ring-1 ring-sky-400"
                : "border-slate-200/70 hover:border-sky-300 dark:border-white/10"
            }`}
            style={{
              background:
                active?.kind === "image" && (active.cover || active.images[0])
                  ? `url(${active.cover || active.images[0]}) center/cover`
                  : `linear-gradient(135deg, ${(active?.colors.length ? active.colors : appearance.themeColors).join(", ")})`,
            }}
            title="跟随站点默认主题"
          >
            <span className="absolute inset-0 bg-slate-950/35" />
            <span className="relative text-white">默认</span>
          </button>

          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setPresetId(preset.id)}
              className={`relative h-11 overflow-hidden rounded-lg border text-[11px] font-medium transition-all cursor-pointer ${
                presetId === preset.id
                  ? "border-sky-500 ring-1 ring-sky-400"
                  : "border-slate-200/70 hover:border-sky-300 dark:border-white/10"
              }`}
              style={{
                background:
                  preset.kind === "image" && (preset.cover || preset.images[0])
                    ? `url(${preset.cover || preset.images[0]}) center/cover`
                    : `linear-gradient(135deg, ${preset.colors.join(", ")})`,
              }}
              title={preset.description || preset.name}
            >
              <span className="absolute inset-0 bg-slate-950/35" />
              <span className="relative line-clamp-2 px-1 text-white">
                {preset.name}
              </span>
            </button>
          ))}
        </div>

        <div className="mt-2.5 flex items-center gap-1 rounded-lg bg-slate-100/80 p-0.5 dark:bg-slate-800/70">
          {(
            [
              ["auto", "跟随系统"],
              ["light", "浅色"],
              ["dark", "深色"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setMode(value)}
              className={`flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                mode === value
                  ? "bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
              title={
                value === "auto"
                  ? `当前系统：${theme === "dark" ? "深色" : "浅色"}`
                  : undefined
              }
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 仅在图片型主题下展示背景图切换与模糊调节 */}
      {hasImageBackground && (
        <div className="mb-4 space-y-3.5 border-t border-slate-200/70 pt-3.5 dark:border-white/10">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                背景图
              </label>
              {images.length > 1 && (
                <button
                  type="button"
                  title="查看全部背景"
                  onClick={() => setShowGrid(!showGrid)}
                  className="flex h-5 w-5 items-center justify-center rounded text-slate-600 transition-colors hover:text-sky-500 dark:text-slate-300 dark:hover:text-sky-400 cursor-pointer"
                >
                  <svg
                    className="h-3.5 w-3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    viewBox="0 0 24 24"
                  >
                    {showGrid ? (
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M4 6h16M4 12h16M4 18h16"
                      />
                    ) : (
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M4 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-4zm10 0a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z"
                      />
                    )}
                  </svg>
                </button>
              )}
            </div>

            {showGrid && images.length > 1 && (
              <div className="mb-2 grid grid-cols-3 gap-1.5">
                {images.map((img) => (
                  <button
                    key={img}
                    type="button"
                    title="选择此背景"
                    onClick={() => {
                      setBgImage(img);
                      setShowGrid(false);
                    }}
                    className={`relative aspect-video overflow-hidden rounded-lg border-2 transition-all cursor-pointer ${
                      bgImage === img
                        ? "border-sky-500 ring-1 ring-sky-500/30"
                        : "border-transparent hover:border-sky-300"
                    }`}
                  >
                    <Image
                      src={img}
                      alt="背景"
                      fill
                      sizes="80px"
                      unoptimized={bypassImageOptimization(img)}
                      className="object-cover"
                    />
                  </button>
                ))}
              </div>
            )}

            <div className="relative aspect-video overflow-hidden rounded-xl border-2 border-white/30 dark:border-white/10">
              <Image
                src={bgImage}
                alt="当前背景"
                fill
                sizes="288px"
                unoptimized={bypassImageOptimization(bgImage)}
                className="object-cover"
              />
              {images.length > 1 && (
                <>
                  <button
                    type="button"
                    title="上一张"
                    onClick={prev}
                    className="absolute left-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white transition-colors hover:bg-black/60 cursor-pointer"
                  >
                    <svg
                      className="h-4 w-4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M15 19l-7-7 7-7"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    title="下一张"
                    onClick={next}
                    className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white transition-colors hover:bg-black/60 cursor-pointer"
                  >
                    <svg
                      className="h-4 w-4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M9 5l7 7-7 7"
                      />
                    </svg>
                  </button>
                </>
              )}
            </div>
          </div>

          <div>
            <label className="mb-2 block text-xs font-semibold text-slate-700 dark:text-slate-300">
              背景模糊度
            </label>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min="0"
                max="20"
                step="1"
                title="背景模糊度"
                value={bgBlur}
                onChange={(e) => setBgBlur(Number(e.target.value))}
                className="h-1.5 flex-1 appearance-none rounded-full bg-white/40 outline-none cursor-pointer dark:bg-slate-700/50"
                style={{
                  background: `linear-gradient(to right, #0284c7 ${(bgBlur / 20) * 100}%, rgba(148,163,184,0.4) ${(bgBlur / 20) * 100}%)`,
                }}
              />
              <span className="w-10 text-right text-xs font-bold text-slate-600 dark:text-slate-400">
                {bgBlur}px
              </span>
            </div>
          </div>
        </div>
      )}

      {/* 字体与字号 */}
      <div className="mb-3.5 border-t border-slate-200/70 pt-3.5 dark:border-white/10">
        <div className="mb-2 flex items-center gap-1.5">
          <Type className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            字体与字号
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {APPEARANCE_FONT_OPTIONS.map((opt) => {
            const activeFont = prefs.fontFamily === opt.value;
            const previewStyle =
              opt.value === "serif"
                ? { fontFamily: '"Songti SC", "Noto Serif SC", Georgia, serif' }
                : opt.value === "mono"
                  ? { fontFamily: 'var(--font-geist-mono, ui-monospace), monospace' }
                  : undefined;

            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => updatePref("fontFamily", opt.value)}
                style={previewStyle}
                className={`flex flex-col items-center rounded-lg border px-2 py-1.5 text-center transition-all cursor-pointer ${
                  activeFont
                    ? "border-sky-500 bg-sky-500/10 text-sky-700 dark:border-sky-400 dark:bg-sky-400/15 dark:text-sky-300"
                    : "border-slate-200/80 bg-white/60 text-slate-700 hover:border-sky-300 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-300"
                }`}
              >
                <span className="text-xs font-bold">{opt.label}</span>
                <span className="text-[10px] opacity-70">{opt.hint}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-2 flex items-center gap-1 rounded-lg bg-slate-100/80 p-0.5 dark:bg-slate-800/70">
          {APPEARANCE_SCALE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => updatePref("fontScale", opt.value)}
              className={`flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                prefs.fontScale === opt.value
                  ? "bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              {opt.label} · {opt.px}
            </button>
          ))}
        </div>
      </div>

      {/* 圆角与点缀色 */}
      <div className="mb-3.5 border-t border-slate-200/70 pt-3.5 dark:border-white/10">
        <div className="mb-2 flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            圆角与点缀色
          </span>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100/80 p-0.5 dark:bg-slate-800/70">
          {APPEARANCE_RADIUS_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => updatePref("radius", opt.value)}
              className={`flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                prefs.radius === opt.value
                  ? "bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="mt-2.5 grid grid-cols-6 gap-1.5">
          {APPEARANCE_ACCENT_OPTIONS.map((opt) => {
            const selected = prefs.accent === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => updatePref("accent", opt.value)}
                title={`点缀色：${opt.label}`}
                aria-label={`点缀色：${opt.label}`}
                className={`flex flex-col items-center gap-1 rounded-lg border py-1.5 text-[10px] font-medium transition-all cursor-pointer ${
                  selected
                    ? "border-slate-900/60 bg-slate-100 text-slate-900 dark:border-white/60 dark:bg-slate-800 dark:text-white"
                    : "border-slate-200/70 bg-white/50 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-800/40 dark:text-slate-400"
                }`}
              >
                <span
                  className="flex h-4 w-4 items-center justify-center rounded-full shadow-xs"
                  style={{ backgroundColor: opt.swatch }}
                >
                  {selected && <Check className="h-2.5 w-2.5 text-white" />}
                </span>
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 宣纸肌理、护眼色温与减弱动画 */}
      <div className="mb-3.5 space-y-2.5 border-t border-slate-200/70 pt-3.5 dark:border-white/10">
        <div className="flex items-center gap-1.5">
          <Eye className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            纸感肌理与护眼
          </span>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100/80 p-0.5 dark:bg-slate-800/70">
          {APPEARANCE_EYECARE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => updatePref("eyeCare", opt.value)}
              className={`flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                prefs.eyeCare === opt.value
                  ? "bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="space-y-2 pt-0.5">
          <button
            type="button"
            role="switch"
            aria-checked={prefs.paperGrain}
            onClick={() => updatePref("paperGrain", !prefs.paperGrain)}
            className="flex w-full items-center justify-between rounded-xl border border-slate-200/70 bg-white/60 px-3 py-2 text-left transition-colors hover:bg-white dark:border-white/10 dark:bg-slate-800/50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <div>
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                宣纸微肌理
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                零网络请求内联书卷纸纹
              </div>
            </div>
            <span
              className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                prefs.paperGrain
                  ? "bg-sky-500"
                  : "bg-slate-300 dark:bg-slate-600"
              }`}
            >
              <span
                className={`h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                  prefs.paperGrain ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={prefs.reducedMotion}
            onClick={() => updatePref("reducedMotion", !prefs.reducedMotion)}
            className="flex w-full items-center justify-between rounded-xl border border-slate-200/70 bg-white/60 px-3 py-2 text-left transition-colors hover:bg-white dark:border-white/10 dark:bg-slate-800/50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <div>
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                减弱动画
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                停止背景流动与多余界面过渡
              </div>
            </div>
            <span
              className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                prefs.reducedMotion
                  ? "bg-sky-500"
                  : "bg-slate-300 dark:bg-slate-600"
              }`}
            >
              <span
                className={`h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                  prefs.reducedMotion ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </span>
          </button>
        </div>
      </div>

      {/* 底部恢复默认 & 站长设为全站默认 */}
      <div className="space-y-2 border-t border-slate-200/70 pt-3 dark:border-white/10">
        <button
          type="button"
          onClick={handleResetAppearance}
          disabled={!hasCustomAppearance}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-slate-100/80 px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200/80 disabled:cursor-not-allowed disabled:opacity-45 dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:bg-slate-700/80 cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>恢复默认</span>
        </button>

        {isAdmin && (
          <button
            type="button"
            onClick={handleSaveSiteDefault}
            disabled={savingDefault}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-slate-800 disabled:opacity-60 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{savingDefault ? "正在保存…" : "设为全站默认外观"}</span>
          </button>
        )}
      </div>
    </div>
  );
}
