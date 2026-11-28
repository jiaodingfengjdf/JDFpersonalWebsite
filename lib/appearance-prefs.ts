/**
 * 全局「外观工作台」偏好模型、DOM 应用器与零闪烁首屏引导脚本生成器。
 *
 * 访客的个性化调节保存在 `localStorage["ui-appearance-v1"]`；
 * 站长可将当前偏好一键保存至 `site_config["ui_appearance_default"]` 作为新访客默认外观。
 * 本模块不依赖任何服务端专属包，可同时被服务端布局与客户端组件安全引用。
 */

export const APPEARANCE_STORAGE_KEY = "ui-appearance-v1";
export const APPEARANCE_SITE_CONFIG_KEY = "ui_appearance_default";
export const APPEARANCE_SITE_CONFIG_DESCRIPTION = "全站默认外观工作台偏好（JSON）";
export const APPEARANCE_CHANGE_EVENT = "ui-appearance-change";

export const APPEARANCE_FONT_FAMILIES = ["sans", "serif", "mono"] as const;
export type AppearanceFontFamily = (typeof APPEARANCE_FONT_FAMILIES)[number];

export const APPEARANCE_FONT_SCALES = ["sm", "md", "lg"] as const;
export type AppearanceFontScale = (typeof APPEARANCE_FONT_SCALES)[number];

export const APPEARANCE_RADII = ["sharp", "balanced", "soft"] as const;
export type AppearanceRadius = (typeof APPEARANCE_RADII)[number];

export const APPEARANCE_ACCENTS = [
  "sky",
  "emerald",
  "amber",
  "indigo",
  "rose",
  "slate",
] as const;
export type AppearanceAccent = (typeof APPEARANCE_ACCENTS)[number];

export const APPEARANCE_EYE_CARE_MODES = ["off", "warm", "sepia"] as const;
export type AppearanceEyeCare = (typeof APPEARANCE_EYE_CARE_MODES)[number];

export interface AppearancePrefs {
  fontFamily: AppearanceFontFamily;
  fontScale: AppearanceFontScale;
  radius: AppearanceRadius;
  accent: AppearanceAccent;
  paperGrain: boolean;
  eyeCare: AppearanceEyeCare;
  reducedMotion: boolean;
}

export const DEFAULT_APPEARANCE_PREFS: Readonly<AppearancePrefs> = {
  fontFamily: "sans",
  fontScale: "md",
  radius: "balanced",
  accent: "sky",
  paperGrain: false,
  eyeCare: "off",
  reducedMotion: false,
};

export function createDefaultAppearancePrefs(): AppearancePrefs {
  return { ...DEFAULT_APPEARANCE_PREFS };
}

export const APPEARANCE_FONT_OPTIONS: ReadonlyArray<{
  value: AppearanceFontFamily;
  label: string;
  hint: string;
}> = [
  { value: "sans", label: "现代无衬线", hint: "清晰利落" },
  { value: "serif", label: "人文衬线", hint: "书卷阅读" },
  { value: "mono", label: "极客等宽", hint: "终端秩序" },
];

export const APPEARANCE_SCALE_OPTIONS: ReadonlyArray<{
  value: AppearanceFontScale;
  label: string;
  px: string;
}> = [
  { value: "sm", label: "紧凑", px: "15px" },
  { value: "md", label: "标准", px: "16px" },
  { value: "lg", label: "舒展", px: "17px" },
];

export const APPEARANCE_RADIUS_OPTIONS: ReadonlyArray<{
  value: AppearanceRadius;
  label: string;
}> = [
  { value: "sharp", label: "终端锐利" },
  { value: "balanced", label: "均衡圆润" },
  { value: "soft", label: "温润卡片" },
];

export const APPEARANCE_ACCENT_OPTIONS: ReadonlyArray<{
  value: AppearanceAccent;
  label: string;
  swatch: string;
}> = [
  { value: "sky", label: "晴空", swatch: "#0ea5e9" },
  { value: "emerald", label: "松石", swatch: "#10b981" },
  { value: "amber", label: "琥珀", swatch: "#f59e0b" },
  { value: "indigo", label: "深海", swatch: "#6366f1" },
  { value: "rose", label: "绯红", swatch: "#f43f5e" },
  { value: "slate", label: "岩灰", swatch: "#64748b" },
];

export const APPEARANCE_EYECARE_OPTIONS: ReadonlyArray<{
  value: AppearanceEyeCare;
  label: string;
}> = [
  { value: "off", label: "标准原色" },
  { value: "warm", label: "暖光 4500K" },
  { value: "sepia", label: "书卷琥珀" },
];

function isOneOf<T extends string>(
  list: readonly T[],
  value: unknown,
): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

/**
 * 将任意来源（JSON 字符串、已解析对象、损坏数据或空值）安全归一化为合法 AppearancePrefs。
 * 任何缺失或越界字段统一回退至 fallback 或内置默认值，绝不抛错。
 */
export function parseAppearancePrefs(
  raw: unknown,
  fallback?: Partial<AppearancePrefs>,
): AppearancePrefs {
  const base: AppearancePrefs = {
    fontFamily: isOneOf(APPEARANCE_FONT_FAMILIES, fallback?.fontFamily)
      ? fallback.fontFamily
      : DEFAULT_APPEARANCE_PREFS.fontFamily,
    fontScale: isOneOf(APPEARANCE_FONT_SCALES, fallback?.fontScale)
      ? fallback.fontScale
      : DEFAULT_APPEARANCE_PREFS.fontScale,
    radius: isOneOf(APPEARANCE_RADII, fallback?.radius)
      ? fallback.radius
      : DEFAULT_APPEARANCE_PREFS.radius,
    accent: isOneOf(APPEARANCE_ACCENTS, fallback?.accent)
      ? fallback.accent
      : DEFAULT_APPEARANCE_PREFS.accent,
    paperGrain:
      typeof fallback?.paperGrain === "boolean"
        ? fallback.paperGrain
        : DEFAULT_APPEARANCE_PREFS.paperGrain,
    eyeCare: isOneOf(APPEARANCE_EYE_CARE_MODES, fallback?.eyeCare)
      ? fallback.eyeCare
      : DEFAULT_APPEARANCE_PREFS.eyeCare,
    reducedMotion:
      typeof fallback?.reducedMotion === "boolean"
        ? fallback.reducedMotion
        : DEFAULT_APPEARANCE_PREFS.reducedMotion,
  };

  let parsed: unknown = raw;
  if (typeof parsed === "string") {
    const trimmed = parsed.trim();
    if (!trimmed) return base;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return base;
    }
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return base;
  }

  const record = parsed as Record<string, unknown>;

  return {
    fontFamily: isOneOf(APPEARANCE_FONT_FAMILIES, record.fontFamily)
      ? record.fontFamily
      : base.fontFamily,
    fontScale: isOneOf(APPEARANCE_FONT_SCALES, record.fontScale)
      ? record.fontScale
      : base.fontScale,
    radius: isOneOf(APPEARANCE_RADII, record.radius)
      ? record.radius
      : base.radius,
    accent: isOneOf(APPEARANCE_ACCENTS, record.accent)
      ? record.accent
      : base.accent,
    paperGrain:
      typeof record.paperGrain === "boolean"
        ? record.paperGrain
        : base.paperGrain,
    eyeCare: isOneOf(APPEARANCE_EYE_CARE_MODES, record.eyeCare)
      ? record.eyeCare
      : base.eyeCare,
    reducedMotion:
      typeof record.reducedMotion === "boolean"
        ? record.reducedMotion
        : base.reducedMotion,
  };
}

export function isSameAppearancePrefs(
  a: AppearancePrefs,
  b: AppearancePrefs,
): boolean {
  return (
    a.fontFamily === b.fontFamily &&
    a.fontScale === b.fontScale &&
    a.radius === b.radius &&
    a.accent === b.accent &&
    a.paperGrain === b.paperGrain &&
    a.eyeCare === b.eyeCare &&
    a.reducedMotion === b.reducedMotion
  );
}

/**
 * 将外观偏好同步写入 `document.documentElement.dataset`，触发 `globals.css` 中的语义化规则。
 */
export function applyAppearancePrefs(prefs: AppearancePrefs): void {
  if (typeof document === "undefined") return;
  const normalized = parseAppearancePrefs(prefs);
  const root = document.documentElement;
  root.dataset.uiFont = normalized.fontFamily;
  root.dataset.uiScale = normalized.fontScale;
  root.dataset.uiRadius = normalized.radius;
  root.dataset.uiAccent = normalized.accent;
  root.dataset.uiGrain = normalized.paperGrain ? "on" : "off";
  root.dataset.uiEyecare = normalized.eyeCare;
  root.dataset.uiMotion = normalized.reducedMotion ? "reduced" : "normal";
}

/**
 * 读取由首屏引导脚本注入在 `<html data-ui-default="...">` 上的服务端默认外观；
 * 若尚未注入则回退到内置默认值。
 */
export function readServerDefaultAppearancePrefs(): AppearancePrefs {
  if (typeof document === "undefined") {
    return createDefaultAppearancePrefs();
  }
  const raw = document.documentElement.dataset.uiDefault;
  return parseAppearancePrefs(raw);
}

export function setServerDefaultAppearanceOnDom(prefs: AppearancePrefs): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.uiDefault = JSON.stringify(
    parseAppearancePrefs(prefs),
  );
}

function dispatchAppearanceChange(prefs: AppearancePrefs): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<AppearancePrefs>(APPEARANCE_CHANGE_EVENT, { detail: prefs }),
  );
}

/**
 * 在浏览器端读取当前生效的外观偏好（优先 localStorage，其次服务端默认，最后内置默认）。
 */
export function readAppearancePrefs(): AppearancePrefs {
  const serverDefault = readServerDefaultAppearancePrefs();
  if (typeof window === "undefined") return serverDefault;
  try {
    const stored = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!stored) return serverDefault;
    return parseAppearancePrefs(stored, serverDefault);
  } catch {
    return serverDefault;
  }
}

/**
 * 保存访客外观偏好至 localStorage、立即应用到 DOM 并广播变更事件。
 */
export function saveAppearancePrefs(prefs: AppearancePrefs): AppearancePrefs {
  const normalized = parseAppearancePrefs(prefs);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(
        APPEARANCE_STORAGE_KEY,
        JSON.stringify(normalized),
      );
    } catch {
      // 隐私模式或存储配额受限时忽略持久化异常，仅在当前会话生效
    }
  }
  applyAppearancePrefs(normalized);
  dispatchAppearanceChange(normalized);
  return normalized;
}

/**
 * 清除本地覆盖并恢复到站点默认外观（若站点未配置则恢复内置默认）。
 */
export function resetAppearancePrefs(): AppearancePrefs {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(APPEARANCE_STORAGE_KEY);
    } catch {
      // 忽略隐私模式异常
    }
  }
  const fallback = readServerDefaultAppearancePrefs();
  applyAppearancePrefs(fallback);
  dispatchAppearanceChange(fallback);
  return fallback;
}

/**
 * 生成纯字符串内联引导脚本，供 `app/(site)/layout.tsx` 注入首屏 `<script>` 实现零闪烁。
 *
 * @param serverDefault 来自 `site_config["ui_appearance_default"]` 的可选默认配置
 */
export function buildAppearanceBootScript(serverDefault?: unknown): string {
  const safeDefault = parseAppearancePrefs(serverDefault);
  const serializedDefault = JSON.stringify(safeDefault).replace(/</g, "\\u003c");
  const storageKey = JSON.stringify(APPEARANCE_STORAGE_KEY);
  const fonts = JSON.stringify(APPEARANCE_FONT_FAMILIES);
  const scales = JSON.stringify(APPEARANCE_FONT_SCALES);
  const radii = JSON.stringify(APPEARANCE_RADII);
  const accents = JSON.stringify(APPEARANCE_ACCENTS);
  const eyeModes = JSON.stringify(APPEARANCE_EYE_CARE_MODES);

  return `try{(function(){var d=${serializedDefault};var r=document.documentElement;r.dataset.uiDefault=JSON.stringify(d);var raw=localStorage.getItem(${storageKey});var p=raw?JSON.parse(raw):null;if(!p||typeof p!=="object"||Array.isArray(p)){p={}}var pick=function(arr,v,fb){return typeof v==="string"&&arr.indexOf(v)!==-1?v:fb};var f=pick(${fonts},p.fontFamily,d.fontFamily);var s=pick(${scales},p.fontScale,d.fontScale);var rad=pick(${radii},p.radius,d.radius);var acc=pick(${accents},p.accent,d.accent);var gr=typeof p.paperGrain==="boolean"?p.paperGrain:d.paperGrain;var eye=pick(${eyeModes},p.eyeCare,d.eyeCare);var mot=typeof p.reducedMotion==="boolean"?p.reducedMotion:d.reducedMotion;r.dataset.uiFont=f;r.dataset.uiScale=s;r.dataset.uiRadius=rad;r.dataset.uiAccent=acc;r.dataset.uiGrain=gr?"on":"off";r.dataset.uiEyecare=eye;r.dataset.uiMotion=mot?"reduced":"normal"})()}catch(e){}`;
}
