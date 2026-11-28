"use client";

import { useEffect } from "react";
import { useBackground } from "@/components/providers/BackgroundProvider";
import {
  APPEARANCE_STORAGE_KEY,
  applyAppearancePrefs,
  readAppearancePrefs,
} from "@/lib/appearance-prefs";

export default function BackgroundRenderer() {
  const { bgImage, bgBlur, useGradient, gradientColors } = useBackground();

  useEffect(() => {
    applyAppearancePrefs(readAppearancePrefs());

    const handleStorage = (event: StorageEvent) => {
      if (event.key === APPEARANCE_STORAGE_KEY || event.key === null) {
        applyAppearancePrefs(readAppearancePrefs());
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  return (
    <>
      <div className="fixed inset-0 -z-10 h-lvh">
        {useGradient ? (
          <div
            className="absolute inset-0 gradient-background"
            style={{
              backgroundImage: `linear-gradient(135deg, ${gradientColors.join(", ")})`,
            }}
          />
        ) : (
          <>
            <div
              className="absolute inset-0 bg-cover bg-center bg-no-repeat"
              style={{
                backgroundImage: `url(${bgImage})`,
              }}
            />
            {/* 深色模式遮罩 */}
            <div className="absolute inset-0 bg-transparent dark:bg-black/60 transition-colors duration-500" />
            {bgBlur > 0 && (
              <div
                className="absolute inset-0"
                style={{
                  backdropFilter: `blur(${bgBlur}px)`,
                  WebkitBackdropFilter: `blur(${bgBlur}px)`,
                }}
              />
            )}
          </>
        )}

        {/* 零网络开销内联 SVG 宣纸微肌理层（由 html[data-ui-grain="on"] 控制显隐） */}
        <svg
          aria-hidden="true"
          className="ui-paper-grain pointer-events-none absolute inset-0 h-full w-full opacity-[0.035] dark:opacity-[0.04]"
        >
          <filter id="ui-xuan-paper-grain">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.78"
              numOctaves={4}
              stitchTiles="stitch"
            />
            <feColorMatrix type="saturate" values="0" />
          </filter>
          <rect width="100%" height="100%" filter="url(#ui-xuan-paper-grain)" />
        </svg>
      </div>

      {/* 护眼色温滤镜层（无 / 暖光 4500K / 书卷琥珀，纯视觉遮罩不拦截任何点击） */}
      <div
        aria-hidden="true"
        className="ui-eyecare-overlay pointer-events-none fixed inset-0 z-40 transition-colors duration-300"
      />
    </>
  );
}
