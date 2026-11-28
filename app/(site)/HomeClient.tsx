"use client";

import BentoDesktop, {
  type HomeActivityMoment,
  type HomeActivityPost,
  type HomePulseSummary,
} from "@/components/home/BentoDesktop";
import {
  createDefaultBentoHomeLayout,
  type BentoHomeLayout,
} from "@/lib/bento-home";

export interface HomeClientProps {
  postCount: number;
  chatterCount: number;
  photoCount: number;
  initialLayout?: BentoHomeLayout;
  recentPosts?: HomeActivityPost[];
  recentMoments?: HomeActivityMoment[];
  pulseSummary?: HomePulseSummary;
}

export default function HomeClient({
  postCount,
  chatterCount,
  photoCount,
  initialLayout,
  recentPosts = [],
  recentMoments = [],
  pulseSummary,
}: HomeClientProps) {
  const resolvedLayout = initialLayout ?? createDefaultBentoHomeLayout();

  return (
    <div className="w-full max-w-6xl mx-auto py-6 md:py-12 px-4 sm:px-10 relative z-10">
      <BentoDesktop
        initialLayout={resolvedLayout}
        postCount={postCount}
        chatterCount={chatterCount}
        photoCount={photoCount}
        recentPosts={recentPosts}
        recentMoments={recentMoments}
        pulseSummary={pulseSummary}
      />
    </div>
  );
}
