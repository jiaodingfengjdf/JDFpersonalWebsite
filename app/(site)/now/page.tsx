import type { Metadata } from "next";
import { asc, desc, eq, inArray, or } from "drizzle-orm";
import { interestModuleByHref, type InterestModule } from "@/lib/interest-modules";
import { buildInterestMetadata } from "@/lib/page-metadata";
import { getDb } from "@/server/db/client";
import {
  chatter,
  gameItem,
  libraryBook,
  libraryProgress,
  nbaGame,
  nbaTeam,
  post,
  project,
  watchItem,
} from "@/server/db/schema";
import { loadSiteSettings } from "@/server/modules/site-settings";
import NowClient, { type NowSnapshotPayload } from "./NowClient";

export const revalidate = 60;

function requireModule(href: string): InterestModule {
  const entry = interestModuleByHref(href);
  if (!entry) throw new Error(`Missing interest module: ${href}`);
  return entry;
}

const MODULE = requireModule("/now");

export async function generateMetadata(): Promise<Metadata> {
  const { profile } = await loadSiteSettings();
  return buildInterestMetadata({
    title: `${MODULE.pageTitle} · ${profile.siteTitle}`,
    description: MODULE.description,
    path: MODULE.href,
    indexable: MODULE.indexable,
  });
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

async function loadNowSnapshot(): Promise<NowSnapshotPayload> {
  const db = getDb();
  const settingsPromise = loadSiteSettings();

  const [
    settings,
    readingRows,
    watchingRows,
    playingRows,
    projectRows,
    latestChatterRows,
    latestPostRows,
    followedTeams,
  ] = await Promise.all([
    settingsPromise,
    db
      .select({
        id: libraryBook.id,
        title: libraryBook.title,
        author: libraryBook.author,
        cover: libraryBook.cover,
        category: libraryBook.category,
        note: libraryBook.note,
        percent: libraryProgress.percent,
        updatedAt: libraryBook.updatedAt,
      })
      .from(libraryBook)
      .leftJoin(libraryProgress, eq(libraryProgress.bookId, libraryBook.id))
      .where(eq(libraryBook.status, "reading"))
      .orderBy(desc(libraryBook.updatedAt))
      .limit(6),
    db
      .select({
        id: watchItem.id,
        kind: watchItem.kind,
        title: watchItem.title,
        year: watchItem.year,
        poster: watchItem.poster,
        progress: watchItem.progress,
        note: watchItem.note,
        updatedAt: watchItem.updatedAt,
      })
      .from(watchItem)
      .where(eq(watchItem.status, "watching"))
      .orderBy(desc(watchItem.updatedAt))
      .limit(6),
    db
      .select({
        id: gameItem.id,
        title: gameItem.title,
        platform: gameItem.platform,
        cover: gameItem.cover,
        hours: gameItem.hours,
        note: gameItem.note,
        updatedAt: gameItem.updatedAt,
      })
      .from(gameItem)
      .where(eq(gameItem.status, "playing"))
      .orderBy(desc(gameItem.updatedAt))
      .limit(6),
    db
      .select({
        id: project.id,
        name: project.name,
        slug: project.slug,
        description: project.description,
        techStack: project.techStack,
        status: project.status,
        statusLabel: project.statusLabel,
        linkGithub: project.linkGithub,
        linkLive: project.linkLive,
      })
      .from(project)
      .orderBy(desc(project.isFeatured), asc(project.sort), desc(project.updatedAt))
      .limit(8),
    db
      .select({
        id: chatter.id,
        content: chatter.content,
        mood: chatter.mood,
        createdAt: chatter.createdAt,
      })
      .from(chatter)
      .where(eq(chatter.status, "published"))
      .orderBy(desc(chatter.createdAt))
      .limit(1),
    db
      .select({
        id: post.id,
        title: post.title,
        slug: post.slug,
        description: post.description,
        wordCount: post.wordCount,
        readingTime: post.readingTime,
        publishedAt: post.publishedAt,
        createdAt: post.createdAt,
      })
      .from(post)
      .where(eq(post.status, "published"))
      .orderBy(desc(post.publishedAt), desc(post.createdAt))
      .limit(1),
    db
      .select({
        code: nbaTeam.code,
        nameEn: nbaTeam.nameEn,
        nameZh: nbaTeam.nameZh,
      })
      .from(nbaTeam)
      .where(eq(nbaTeam.follow, 1))
      .orderBy(asc(nbaTeam.nameZh)),
  ]);

  const activeProjects = projectRows
    .filter(
      (p) =>
        p.status === "developing" ||
        p.status === "active" ||
        projectRows.indexOf(p) < 3,
    )
    .slice(0, 4);

  const followCodes = followedTeams.map((t) => t.code);
  const recentNbaGames =
    followCodes.length > 0
      ? await db
          .select()
          .from(nbaGame)
          .where(
            or(
              inArray(nbaGame.homeCode, followCodes),
              inArray(nbaGame.awayCode, followCodes),
            ),
          )
          .orderBy(desc(nbaGame.startAt))
          .limit(6)
      : await db
          .select()
          .from(nbaGame)
          .orderBy(desc(nbaGame.startAt))
          .limit(4);

  const latestChatter = latestChatterRows[0] ?? null;
  const latestPost = latestPostRows[0] ?? null;

  return {
    generatedAt: new Date().toISOString(),
    profile: {
      siteTitle: settings.profile.siteTitle,
      siteUrl: settings.profile.url,
      authorName: settings.profile.authorName,
      bio: settings.profile.bio,
      avatarUrl: settings.profile.avatarUrl,
      github: settings.profile.social.github,
      email: settings.profile.social.email,
    },
    reading: readingRows.map((b) => ({
      id: b.id,
      title: b.title,
      author: b.author,
      cover: b.cover,
      category: b.category,
      note: b.note,
      percent: b.percent !== null ? Math.round(b.percent) : null,
    })),
    watching: watchingRows.map((w) => ({
      id: w.id,
      kind: w.kind,
      title: w.title,
      year: w.year,
      poster: w.poster,
      progress: w.progress,
      note: w.note,
    })),
    playing: playingRows.map((g) => ({
      id: g.id,
      title: g.title,
      platform: g.platform,
      cover: g.cover,
      hours: Math.round(g.hours * 10) / 10,
      note: g.note,
    })),
    projects: activeProjects.map((p) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      description: p.description ?? "",
      techStack: parseStringArray(p.techStack).slice(0, 5),
      statusLabel: p.statusLabel || "持续迭代",
      link: p.linkLive || p.linkGithub || "/projects",
    })),
    latestChatter: latestChatter
      ? {
          id: latestChatter.id,
          content: latestChatter.content,
          mood: latestChatter.mood ?? "",
          createdAt: latestChatter.createdAt?.toISOString() ?? null,
        }
      : null,
    latestPost: latestPost
      ? {
          title: latestPost.title,
          slug: latestPost.slug,
          description: latestPost.description ?? "",
          wordCount: latestPost.wordCount ?? 0,
          publishedAt:
            (latestPost.publishedAt ?? latestPost.createdAt)?.toISOString() ??
            null,
        }
      : null,
    nba: {
      followedTeams: followedTeams.map((t) => ({
        code: t.code,
        name: t.nameZh || t.nameEn || t.code,
      })),
      games: recentNbaGames.map((g) => ({
        gameId: g.gameId,
        homeCode: g.homeCode,
        awayCode: g.awayCode,
        homeName: g.homeName || g.homeCode,
        awayName: g.awayName || g.awayCode,
        homeScore: g.homeScore,
        awayScore: g.awayScore,
        status: g.status,
        detail: g.detail,
        startAt: g.startAt,
      })),
    },
  };
}

export default async function NowPage() {
  const snapshot = await loadNowSnapshot();

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 relative z-10 sm:px-6 lg:px-8">
      <NowClient snapshot={snapshot} />
    </div>
  );
}
