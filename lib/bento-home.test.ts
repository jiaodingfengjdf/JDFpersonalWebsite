import { describe, expect, it } from "vitest";
import {
  BENTO_MODULE_CATALOG,
  BENTO_MODULE_IDS,
  BENTO_SPAN_META,
  createBentoPresetLayout,
  createDefaultBentoHomeLayout,
  parseBentoHomeLayout,
  reorderBentoCards,
  toggleBentoCardVisibility,
  updateBentoCardSpan,
} from "./bento-home";
import {
  applyAppearancePrefs,
  buildAppearanceBootScript,
  createDefaultAppearancePrefs,
  parseAppearancePrefs,
} from "./appearance-prefs";

describe("bento-home layout parser & presets", () => {
  it("falls back to classic preset for empty or malformed inputs", () => {
    const classic = createDefaultBentoHomeLayout();
    expect(classic.preset).toBe("classic");
    expect(classic.items.map((i) => i.id)).toEqual([...BENTO_MODULE_IDS]);

    expect(parseBentoHomeLayout(undefined)).toEqual(classic);
    expect(parseBentoHomeLayout(null)).toEqual(classic);
    expect(parseBentoHomeLayout("")).toEqual(classic);
    expect(parseBentoHomeLayout("{broken-json")).toEqual(classic);
    expect(parseBentoHomeLayout(12345)).toEqual(classic);
    expect(parseBentoHomeLayout([])).toEqual(classic);
  });

  it("maps 12-column desktop spans accurately across all 3 presets", () => {
    expect(BENTO_SPAN_META.sm.gridClass).toBe("md:col-span-4");
    expect(BENTO_SPAN_META.md.gridClass).toBe("md:col-span-6");
    expect(BENTO_SPAN_META.lg.gridClass).toBe("md:col-span-8");
    expect(BENTO_SPAN_META.full.gridClass).toBe("md:col-span-12");

    const classic = createBentoPresetLayout("classic");
    expect(classic.items.every((item) => item.visible)).toBe(true);

    const research = createBentoPresetLayout("research");
    expect(research.preset).toBe("research");
    expect(research.items[0]?.id).toBe("search");
    expect(research.items[1]?.id).toBe("pulse");
    expect(research.items.find((i) => i.id === "music")?.visible).toBe(false);

    const reading = createBentoPresetLayout("reading");
    expect(reading.preset).toBe("reading");
    expect(reading.items.find((i) => i.id === "music")?.visible).toBe(false);
    expect(reading.items.find((i) => i.id === "lyric")?.visible).toBe(false);
    expect(reading.items.find((i) => i.id === "dashboard")?.visible).toBe(false);
    expect(reading.items.find((i) => i.id === "posts")?.visible).toBe(true);
  });

  it("deduplicates repeated module ids, strips unknown ids, and appends missing catalog modules", () => {
    const raw = JSON.stringify({
      version: 1,
      preset: "custom",
      items: [
        { id: "pulse", title: "今日脉搏置顶", visible: true, span: "full" },
        { id: "pulse", title: "重复项应被丢弃", visible: false, span: "sm" },
        { id: "unknown_widget", visible: true, span: "md" },
        { id: "posts", visible: true, span: "hero" }, // alias -> lg
        { id: "photos", visible: false, span: "compact" }, // alias -> sm
        { id: "moments", visible: true, span: "wide" }, // alias -> md
      ],
    });

    const parsed = parseBentoHomeLayout(raw);
    expect(parsed.preset).toBe("custom");
    expect(parsed.items).toHaveLength(BENTO_MODULE_CATALOG.length);
    expect(parsed.items[0]).toEqual({
      id: "pulse",
      title: "今日脉搏置顶",
      visible: true,
      span: "full",
    });
    expect(parsed.items[1]?.id).toBe("posts");
    expect(parsed.items[1]?.span).toBe("lg");
    expect(parsed.items[2]?.id).toBe("photos");
    expect(parsed.items[2]?.span).toBe("sm");
    expect(parsed.items[2]?.visible).toBe(false);
    expect(parsed.items[3]?.id).toBe("moments");
    expect(parsed.items[3]?.span).toBe("md");

    // Missing catalog modules are appended at the end without duplicates
    const uniqueIds = new Set(parsed.items.map((item) => item.id));
    expect(uniqueIds.size).toBe(BENTO_MODULE_CATALOG.length);
  });

  it("prevents an all-hidden layout from rendering an empty homepage", () => {
    const allHidden = BENTO_MODULE_IDS.map((id) => ({
      id,
      visible: false,
      span: "md",
    }));

    const parsed = parseBentoHomeLayout(allHidden);
    expect(parsed.items.some((item) => item.visible)).toBe(true);
    expect(parsed.items.find((item) => item.id === "profile")?.visible).toBe(true);
  });

  it("supports reordering, span updates, and safe visibility toggling", () => {
    let layout = createDefaultBentoHomeLayout();
    layout = reorderBentoCards(layout, "pulse", "profile");
    expect(layout.preset).toBe("custom");
    expect(layout.items.map((i) => i.id).slice(0, 3)).toEqual([
      "search",
      "pulse",
      "profile",
    ]);

    layout = updateBentoCardSpan(layout, "profile", "md");
    expect(layout.items.find((i) => i.id === "profile")?.span).toBe("md");

    // Hide all except search; trying to hide search (the last visible card) should be a no-op
    for (const id of BENTO_MODULE_IDS) {
      if (id !== "search") {
        layout = toggleBentoCardVisibility(layout, id);
      }
    }
    expect(layout.items.filter((i) => i.visible)).toHaveLength(1);
    const afterAttempt = toggleBentoCardVisibility(layout, "search");
    expect(afterAttempt.items.find((i) => i.id === "search")?.visible).toBe(true);
  });
});

describe("appearance-prefs parser & boot script", () => {
  it("normalizes partial, invalid, or JSON-encoded preferences safely", () => {
    const defaults = createDefaultAppearancePrefs();
    expect(parseAppearancePrefs(undefined)).toEqual(defaults);
    expect(parseAppearancePrefs(null)).toEqual(defaults);
    expect(parseAppearancePrefs("{bad")).toEqual(defaults);
    expect(parseAppearancePrefs(["array"])).toEqual(defaults);

    const parsed = parseAppearancePrefs(
      JSON.stringify({
        fontFamily: "serif",
        fontScale: "lg",
        radius: "soft",
        accent: "amber",
        paperGrain: true,
        eyeCare: "warm",
        reducedMotion: true,
      }),
    );

    expect(parsed).toEqual({
      fontFamily: "serif",
      fontScale: "lg",
      radius: "soft",
      accent: "amber",
      paperGrain: true,
      eyeCare: "warm",
      reducedMotion: true,
    });

    const partialWithInvalid = parseAppearancePrefs(
      {
        fontFamily: "comic-sans",
        fontScale: "sm",
        accent: "emerald",
        eyeCare: "invalid",
      },
      { radius: "sharp", paperGrain: true },
    );

    expect(partialWithInvalid).toEqual({
      fontFamily: "sans",
      fontScale: "sm",
      radius: "sharp",
      accent: "emerald",
      paperGrain: true,
      eyeCare: "off",
      reducedMotion: false,
    });
  });

  it("generates an XSS-safe inline boot script and handles SSR applyAppearancePrefs", () => {
    expect(() => applyAppearancePrefs(createDefaultAppearancePrefs())).not.toThrow();

    const script = buildAppearanceBootScript({
      fontFamily: "mono",
      accent: "emerald",
      paperGrain: true,
    });

    expect(script).toContain("ui-appearance-v1");
    expect(script).toContain('"fontFamily":"mono"');
    expect(script).toContain('"accent":"emerald"');
    expect(script).not.toContain("</script");
  });
});
