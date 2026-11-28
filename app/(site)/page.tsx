import WelcomeScreen from "@/components/layout/WelcomeScreen";
import type {
  HomeActivityMoment,
  HomeActivityPost,
  HomePulseSummary,
} from "@/components/home/BentoDesktop";
import { BENTO_HOME_CONFIG_KEY, parseBentoHomeLayout } from "@/lib/bento-home";
import { formatMoney } from "@/lib/format";
import { logError } from "@/server/http/logger";
import { getChattersService } from "@/server/modules/chatters";
import { getCollectionService } from "@/server/modules/collection";
import { collectionQuery } from "@/server/modules/collection/contracts";
import { getFeedService } from "@/server/modules/feed";
import { getMarketService } from "@/server/modules/market";
import { getNbaService } from "@/server/modules/nba";
import { getPostsService } from "@/server/modules/posts";
import { getCachedPublicSiteConfig } from "@/server/modules/site-config";
import { getSiteStatsService } from "@/server/modules/site-stats";
import HomeClient from "./HomeClient";

export const revalidate = 60;

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

async function fetchStats() {
  try {
    return await getSiteStatsService().get();
  } catch (error) {
    logError("Failed to load homepage stats", error);
    return { postCount: 0, chatterCount: 0, photoCount: 0 };
  }
}

async function fetchRecentPosts(): Promise<HomeActivityPost[]> {
  try {
    const rows = await getPostsService().list({
      status: "published",
      page: 1,
      size: 4,
    });
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      slug: row.slug,
      category: row.category,
      readingTime: row.reading_time,
      publishedAt: row.published_at,
      createdAt: row.created_at,
      views: row.views,
    }));
  } catch (error) {
    logError("Failed to load homepage recent posts", error);
    return [];
  }
}

async function fetchRecentMoments(): Promise<HomeActivityMoment[]> {
  try {
    const rows = await getChattersService().list({
      status: "published",
      page: 1,
      size: 4,
    });
    return rows.map((row) => ({
      id: row.id,
      content: row.content,
      mood: row.mood,
      createdAt: row.created_at,
      likes: row.likes,
    }));
  } catch (error) {
    logError("Failed to load homepage recent moments", error);
    return [];
  }
}

/**
 * 读取公开简报脉冲摘要（绝不读取 cookies / getAdminSession，保障 60s ISR 稳定命中）。
 */
async function fetchPublicPulseSummary(): Promise<HomePulseSummary> {
  const [news, nba, collection, quotes] = await Promise.all([
    getFeedService()
      .list({ limit: 3 })
      .catch(() => []),
    getNbaService()
      .list({ days: 1 })
      .catch(() => []),
    getCollectionService()
      .list(collectionQuery.parse({ size: 3 }), { includePrivate: false })
      .catch(() => ({ items: [], total: 0, counts: {} })),
    withTimeout(
      getMarketService()
        .quotes()
        .catch(() => []),
      1200,
      [],
    ),
  ]);

  const topQuote = quotes.find(
    (item) => Number.isFinite(item.price) && item.price > 0,
  );
  let marketHighlight: string | null = null;
  if (topQuote) {
    const kind =
      topQuote.kind === "fund"
        ? "fund"
        : topQuote.kind === "index"
          ? "index"
          : "stock";
    const pct = Number.isFinite(topQuote.change_pct)
      ? `${topQuote.change_pct >= 0 ? "+" : ""}${topQuote.change_pct.toFixed(2)}%`
      : "";
    marketHighlight = `${topQuote.name} ${formatMoney(topQuote.price, { kind })} ${pct}`.trim();
  }

  return {
    newsCount: news.length,
    latestNewsTitle: news[0]?.title ?? null,
    nbaGameCount: nba.length,
    nbaLiveCount: nba.filter((g) => g.status === "live").length,
    marketHighlight,
    collectionCount: collection.total,
  };
}

export default async function Home() {
  const [stats, publicConfig, recentPosts, recentMoments, pulseSummary] =
    await Promise.all([
      fetchStats(),
      getCachedPublicSiteConfig().catch((error) => {
        logError("Failed to load public site config on homepage", error);
        return {} as Record<string, unknown>;
      }),
      fetchRecentPosts(),
      fetchRecentMoments(),
      fetchPublicPulseSummary(),
    ]);

  const initialLayout = parseBentoHomeLayout(
    publicConfig[BENTO_HOME_CONFIG_KEY],
  );

  return (
    <>
      {process.env.WELCOME_DISABLED === "1" ? null : <WelcomeScreen />}
      <HomeClient
        postCount={stats.postCount}
        chatterCount={stats.chatterCount}
        photoCount={stats.photoCount}
        initialLayout={initialLayout}
        recentPosts={recentPosts}
        recentMoments={recentMoments}
        pulseSummary={pulseSummary}
      />
    </>
  );
}
