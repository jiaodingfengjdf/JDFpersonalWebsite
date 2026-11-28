/**
 * 首页 Bento Grid 模块化桌面布局模型、组件目录、跨度规格与 3 套站长预设。
 *
 * 权限策略：
 * - 默认向所有访客直接展示站长保存在 `site_config["home_bento_layout"]` 中的固定编排布局；
 * - 访客不在本地覆盖布局；仅已登录站长可在前台进入编排模式拖拽、改跨度、切换显隐并持久化到云端。
 *
 * 本模块无服务端依赖，可同时在 RSC（`app/(site)/page.tsx`）与客户端组件中安全调用。
 */

export const BENTO_HOME_CONFIG_KEY = "home_bento_layout";
export const BENTO_HOME_CONFIG_DESCRIPTION = "首页 Bento 模块化桌面布局（JSON）";

export const BENTO_MODULE_IDS = [
  "search",
  "profile",
  "music",
  "lyric",
  "pulse",
  "photos",
  "posts",
  "moments",
  "activity",
  "dashboard",
] as const;

export type BentoModuleId = (typeof BENTO_MODULE_IDS)[number];

export const BENTO_SPANS = ["sm", "md", "lg", "full"] as const;
export type BentoSpan = (typeof BENTO_SPANS)[number];

export const BENTO_PRESET_IDS = ["classic", "research", "reading"] as const;
export type BentoPresetId = (typeof BENTO_PRESET_IDS)[number];

export interface BentoSpanMeta {
  span: BentoSpan;
  /** 12 列桌面栅格占用的列数 */
  cols: 4 | 6 | 8 | 12;
  /** 静态完整 Tailwind 类名，确保 JIT 编译完整扫描 */
  gridClass: string;
  label: string;
  shortLabel: string;
}

export const BENTO_SPAN_META: Readonly<Record<BentoSpan, BentoSpanMeta>> = {
  sm: {
    span: "sm",
    cols: 4,
    gridClass: "md:col-span-4",
    label: "单格 4列",
    shortLabel: "4列",
  },
  md: {
    span: "md",
    cols: 6,
    gridClass: "md:col-span-6",
    label: "双列 6列",
    shortLabel: "6列",
  },
  lg: {
    span: "lg",
    cols: 8,
    gridClass: "md:col-span-8",
    label: "主卡 8列",
    shortLabel: "8列",
  },
  full: {
    span: "full",
    cols: 12,
    gridClass: "md:col-span-12",
    label: "通栏 12列",
    shortLabel: "通栏",
  },
};

export interface BentoModuleCatalogEntry {
  id: BentoModuleId;
  title: string;
  description: string;
  defaultSpan: BentoSpan;
  defaultVisible: boolean;
}

export const BENTO_MODULE_CATALOG: ReadonlyArray<BentoModuleCatalogEntry> = [
  {
    id: "search",
    title: "全局搜索栏",
    description: "站内文章、书影音、行情检索与命令面板入口",
    defaultSpan: "full",
    defaultVisible: true,
  },
  {
    id: "profile",
    title: "个人名片卡",
    description: "站长简介、文章/说说/相册统计与社交订阅触点",
    defaultSpan: "lg",
    defaultVisible: true,
  },
  {
    id: "music",
    title: "黑胶云音乐",
    description: "云歌单黑胶播放器与每日一言切换",
    defaultSpan: "sm",
    defaultVisible: true,
  },
  {
    id: "lyric",
    title: "实时歌词条",
    description: "律动声波与逐字打字机歌词展示栏",
    defaultSpan: "full",
    defaultVisible: true,
  },
  {
    id: "pulse",
    title: "今日脉搏",
    description: "实时行情、NBA 赛况、聚合资讯与阅读续接矩阵",
    defaultSpan: "full",
    defaultVisible: true,
  },
  {
    id: "photos",
    title: "精选相册预览",
    description: "精选摄影画幅交叉轮播与快速直达照片墙",
    defaultSpan: "sm",
    defaultVisible: true,
  },
  {
    id: "posts",
    title: "最新文章轮播",
    description: "置顶主视觉文章与近期新作三联卡片",
    defaultSpan: "lg",
    defaultVisible: true,
  },
  {
    id: "moments",
    title: "最新说说快贴",
    description: "手势叠卡交互的日常随笔与心情切片",
    defaultSpan: "md",
    defaultVisible: true,
  },
  {
    id: "activity",
    title: "创作与生活脉络",
    description: "近期创作活跃度脉络与专栏/随笔/行情/书架直达",
    defaultSpan: "md",
    defaultVisible: true,
  },
  {
    id: "dashboard",
    title: "全站数据面板",
    description: "数字翻牌时钟、站点稳定运行时长与备案信息",
    defaultSpan: "full",
    defaultVisible: true,
  },
];

const CATALOG_MAP: ReadonlyMap<BentoModuleId, BentoModuleCatalogEntry> = new Map(
  BENTO_MODULE_CATALOG.map((entry) => [entry.id, entry]),
);

export interface BentoCardItem {
  id: BentoModuleId;
  title: string;
  visible: boolean;
  span: BentoSpan;
}

export interface BentoHomeLayout {
  version: 1;
  preset: BentoPresetId | "custom";
  items: BentoCardItem[];
}

export interface BentoPresetDefinition {
  id: BentoPresetId;
  name: string;
  tagline: string;
  items: ReadonlyArray<{ id: BentoModuleId; visible: boolean; span: BentoSpan }>;
}

export const BENTO_PRESETS: Readonly<Record<BentoPresetId, BentoPresetDefinition>> = {
  classic: {
    id: "classic",
    name: "经典全览",
    tagline: "8+4 名片与音乐 · 今日脉搏 · 4+8 影像与长文 · 6+6 说说与脉络",
    items: [
      { id: "search", visible: true, span: "full" },
      { id: "profile", visible: true, span: "lg" },
      { id: "music", visible: true, span: "sm" },
      { id: "lyric", visible: true, span: "full" },
      { id: "pulse", visible: true, span: "full" },
      { id: "photos", visible: true, span: "sm" },
      { id: "posts", visible: true, span: "lg" },
      { id: "moments", visible: true, span: "md" },
      { id: "activity", visible: true, span: "md" },
      { id: "dashboard", visible: true, span: "full" },
    ],
  },
  research: {
    id: "research",
    name: "投研盯盘",
    tagline: "行情与资讯脉搏置顶优先 · 高密度投研与创作工作流",
    items: [
      { id: "search", visible: true, span: "full" },
      { id: "pulse", visible: true, span: "full" },
      { id: "activity", visible: true, span: "md" },
      { id: "profile", visible: true, span: "md" },
      { id: "posts", visible: true, span: "lg" },
      { id: "moments", visible: true, span: "sm" },
      { id: "dashboard", visible: true, span: "full" },
      { id: "photos", visible: false, span: "sm" },
      { id: "music", visible: false, span: "sm" },
      { id: "lyric", visible: false, span: "full" },
    ],
  },
  reading: {
    id: "reading",
    name: "沉浸创作",
    tagline: "极简人文阅读优先 · 收起音乐歌词与运行仪表盘",
    items: [
      { id: "search", visible: true, span: "full" },
      { id: "profile", visible: true, span: "lg" },
      { id: "activity", visible: true, span: "sm" },
      { id: "posts", visible: true, span: "lg" },
      { id: "photos", visible: true, span: "sm" },
      { id: "moments", visible: true, span: "full" },
      { id: "pulse", visible: true, span: "full" },
      { id: "music", visible: false, span: "sm" },
      { id: "lyric", visible: false, span: "full" },
      { id: "dashboard", visible: false, span: "full" },
    ],
  },
};

export function createBentoPresetLayout(presetId: BentoPresetId): BentoHomeLayout {
  const def = BENTO_PRESETS[presetId] ?? BENTO_PRESETS.classic;
  const seen = new Set<BentoModuleId>();
  const items: BentoCardItem[] = [];

  for (const raw of def.items) {
    const meta = CATALOG_MAP.get(raw.id);
    if (!meta || seen.has(raw.id)) continue;
    seen.add(raw.id);
    items.push({
      id: raw.id,
      title: meta.title,
      visible: raw.visible,
      span: raw.span,
    });
  }

  for (const meta of BENTO_MODULE_CATALOG) {
    if (!seen.has(meta.id)) {
      items.push({
        id: meta.id,
        title: meta.title,
        visible: meta.defaultVisible,
        span: meta.defaultSpan,
      });
    }
  }

  return {
    version: 1,
    preset: def.id,
    items,
  };
}

export function createDefaultBentoHomeLayout(): BentoHomeLayout {
  return createBentoPresetLayout("classic");
}

function normalizeSpan(raw: unknown, fallback: BentoSpan): BentoSpan {
  if (typeof raw !== "string") return fallback;
  const val = raw.trim().toLowerCase();
  if (val === "sm" || val === "compact") return "sm";
  if (val === "md" || val === "wide") return "md";
  if (val === "lg" || val === "hero") return "lg";
  if (val === "full") return "full";
  return fallback;
}

function isModuleId(value: unknown): value is BentoModuleId {
  return (
    typeof value === "string" &&
    (BENTO_MODULE_IDS as readonly string[]).includes(value)
  );
}

function isPresetId(value: unknown): value is BentoPresetId {
  return (
    typeof value === "string" &&
    (BENTO_PRESET_IDS as readonly string[]).includes(value)
  );
}

/**
 * 解析并归一化任意存储形态的首页 Bento 编排配置：
 * - 支持 JSON 字符串、完整布局对象 `{ preset, items }`、或裸数组 `items`；
 * - 自动过滤未知组件 ID、对重复 ID 去重（保留首次出现位置）；
 * - 自动在末尾补齐新增或缺失的标准模块（使用目录默认规格）；
 * - 若所有模块都被误设为隐藏，保底点亮 `profile`（个人名片卡），避免首页空白；
 * - 遇到空值或损坏 JSON 统一回退到 `"classic"` 预设，绝不抛错。
 */
export function parseBentoHomeLayout(raw: unknown): BentoHomeLayout {
  let value: unknown = raw;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return createDefaultBentoHomeLayout();
    if (isPresetId(trimmed)) {
      return createBentoPresetLayout(trimmed);
    }
    try {
      value = JSON.parse(trimmed);
    } catch {
      return createDefaultBentoHomeLayout();
    }
  }

  if (isPresetId(value)) {
    return createBentoPresetLayout(value);
  }

  let rawItems: unknown[] | null = null;
  let preset: BentoPresetId | "custom" = "custom";

  if (Array.isArray(value)) {
    rawItems = value;
  } else if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if (isPresetId(record.preset)) {
      preset = record.preset;
    } else if (record.preset === "custom") {
      preset = "custom";
    }

    if (Array.isArray(record.items)) {
      rawItems = record.items;
    } else if (Array.isArray(record.cards)) {
      rawItems = record.cards;
    } else if (isPresetId(record.preset)) {
      return createBentoPresetLayout(record.preset);
    }
  }

  if (!rawItems) {
    return createDefaultBentoHomeLayout();
  }

  const seen = new Set<BentoModuleId>();
  const items: BentoCardItem[] = [];

  for (const entry of rawItems) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    if (!isModuleId(rec.id) || seen.has(rec.id)) {
      continue;
    }
    const meta = CATALOG_MAP.get(rec.id);
    if (!meta) continue;

    seen.add(rec.id);
    const customTitle =
      typeof rec.title === "string" ? rec.title.trim().slice(0, 40) : "";

    items.push({
      id: rec.id,
      title: customTitle || meta.title,
      visible: typeof rec.visible === "boolean" ? rec.visible : meta.defaultVisible,
      span: normalizeSpan(rec.span, meta.defaultSpan),
    });
  }

  if (items.length === 0) {
    return createDefaultBentoHomeLayout();
  }

  for (const meta of BENTO_MODULE_CATALOG) {
    if (!seen.has(meta.id)) {
      items.push({
        id: meta.id,
        title: meta.title,
        visible: meta.defaultVisible,
        span: meta.defaultSpan,
      });
    }
  }

  if (!items.some((item) => item.visible)) {
    const fallbackTarget =
      items.find((item) => item.id === "profile") ?? items[0];
    if (fallbackTarget) {
      fallbackTarget.visible = true;
    }
  }

  return {
    version: 1,
    preset,
    items,
  };
}

export function updateBentoCardSpan(
  layout: BentoHomeLayout,
  id: BentoModuleId,
  span: BentoSpan,
): BentoHomeLayout {
  return {
    version: 1,
    preset: "custom",
    items: layout.items.map((item) =>
      item.id === id ? { ...item, span } : item,
    ),
  };
}

/**
 * 切换单个卡片显隐；若当前仅剩 1 张可见卡片且试图隐藏它，则保持原状以防桌面全空。
 */
export function toggleBentoCardVisibility(
  layout: BentoHomeLayout,
  id: BentoModuleId,
): BentoHomeLayout {
  const visibleCount = layout.items.filter((item) => item.visible).length;
  const target = layout.items.find((item) => item.id === id);
  if (!target) return layout;
  if (target.visible && visibleCount <= 1) {
    return layout;
  }

  return {
    version: 1,
    preset: "custom",
    items: layout.items.map((item) =>
      item.id === id ? { ...item, visible: !item.visible } : item,
    ),
  };
}

export function reorderBentoCards(
  layout: BentoHomeLayout,
  activeId: BentoModuleId,
  overId: BentoModuleId,
): BentoHomeLayout {
  if (activeId === overId) return layout;
  const oldIndex = layout.items.findIndex((item) => item.id === activeId);
  const newIndex = layout.items.findIndex((item) => item.id === overId);
  if (oldIndex === -1 || newIndex === -1) return layout;

  const next = [...layout.items];
  const [moved] = next.splice(oldIndex, 1);
  next.splice(newIndex, 0, moved);

  return {
    version: 1,
    preset: "custom",
    items: next,
  };
}
