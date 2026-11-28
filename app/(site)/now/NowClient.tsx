"use client";
/* eslint-disable @next/next/no-img-element -- 头像与本地生成的 Data URL 二维码直接使用原生 img */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Clapperboard,
  Copy,
  Download,
  FileText,
  FolderGit2,
  Gamepad2,
  Globe,
  Mail,
  MessageSquare,
  QrCode,
  Trophy,
  X,
} from "lucide-react";

export interface NowSnapshotPayload {
  generatedAt: string;
  profile: {
    siteTitle: string;
    siteUrl: string;
    authorName: string;
    bio: string;
    avatarUrl: string;
    github: string;
    email: string;
  };
  reading: Array<{
    id: number;
    title: string;
    author: string;
    cover: string;
    category: string;
    note: string;
    percent: number | null;
  }>;
  watching: Array<{
    id: number;
    kind: string;
    title: string;
    year: number | null;
    poster: string;
    progress: string;
    note: string;
  }>;
  playing: Array<{
    id: number;
    title: string;
    platform: string;
    cover: string;
    hours: number;
    note: string;
  }>;
  projects: Array<{
    id: number;
    name: string;
    slug: string;
    description: string;
    techStack: string[];
    statusLabel: string;
    link: string;
  }>;
  latestChatter: {
    id: number;
    content: string;
    mood: string;
    createdAt: string | null;
  } | null;
  latestPost: {
    title: string;
    slug: string;
    description: string;
    wordCount: number;
    publishedAt: string | null;
  } | null;
  nba: {
    followedTeams: Array<{ code: string; name: string }>;
    games: Array<{
      gameId: string;
      homeCode: string;
      awayCode: string;
      homeName: string;
      awayName: string;
      homeScore: number;
      awayScore: number;
      status: string;
      detail: string;
      startAt: number;
    }>;
  };
}

type CardQrMode = "url" | "vcard";

export default function NowClient({
  snapshot,
}: {
  snapshot: NowSnapshotPayload;
}) {
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrMode, setQrMode] = useState<CardQrMode>("url");
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);

  const resolvedNowUrl = useMemo(() => {
    const configured = snapshot.profile.siteUrl.trim().replace(/\/+$/, "");
    if (configured) return `${configured}/now`;
    if (typeof window !== "undefined") return `${window.location.origin}/now`;
    return "/now";
  }, [snapshot.profile.siteUrl]);

  const qrContent = useMemo(() => {
    if (qrMode === "url") return resolvedNowUrl;
    const lines = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      `FN:${snapshot.profile.authorName}`,
      snapshot.profile.siteTitle ? `ORG:${snapshot.profile.siteTitle}` : "",
      snapshot.profile.email ? `EMAIL:${snapshot.profile.email}` : "",
      `URL:${resolvedNowUrl}`,
      snapshot.profile.bio ? `NOTE:${snapshot.profile.bio.replace(/\n+/g, " ")}` : "",
      "END:VCARD",
    ].filter(Boolean);
    return lines.join("\n");
  }, [qrMode, resolvedNowUrl, snapshot.profile]);

  useEffect(() => {
    if (!qrModalOpen) return;
    let cancelled = false;
    QRCode.toDataURL(qrContent, {
      width: 320,
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [qrModalOpen, qrContent]);

  async function handleCopyCardUrl() {
    try {
      await navigator.clipboard.writeText(resolvedNowUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard denial
    }
  }

  function handleDownloadQr() {
    if (!qrDataUrl) return;
    const a = document.createElement("a");
    a.href = qrDataUrl;
    a.download = `${snapshot.profile.authorName || "digital-card"}-now-qr.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  return (
    <div className="space-y-6">
      {/* 顶部个人数字分身名片区 */}
      <section className="rounded-3xl border border-white/55 bg-white/75 p-6 shadow-sm backdrop-blur-2xl dark:border-white/10 dark:bg-slate-900/75 sm:p-8">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-4">
            {snapshot.profile.avatarUrl && (
              <img
                src={snapshot.profile.avatarUrl}
                alt={snapshot.profile.authorName}
                className="h-16 w-16 shrink-0 rounded-2xl border border-slate-200/80 object-cover shadow-sm dark:border-white/15 sm:h-20 sm:w-20"
              />
            )}
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                NOW · 此刻状态实时同步
              </div>
              <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
                {snapshot.profile.authorName}
                <span className="ml-2 text-sm font-normal text-slate-400">
                  /now
                </span>
              </h1>
              {snapshot.profile.bio && (
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {snapshot.profile.bio}
                </p>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <Globe className="h-3.5 w-3.5 text-sky-500" />
                  快照生成于{" "}
                  {new Date(snapshot.generatedAt).toLocaleString("zh-CN", {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                {snapshot.profile.github && (
                  <a
                    href={snapshot.profile.github}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 hover:text-sky-600 dark:hover:text-sky-400"
                  >
                    GitHub
                    <ArrowUpRight className="h-3 w-3" />
                  </a>
                )}
                {snapshot.profile.email && (
                  <a
                    href={`mailto:${snapshot.profile.email}`}
                    className="inline-flex items-center gap-1 hover:text-sky-600 dark:hover:text-sky-400"
                  >
                    <Mail className="h-3 w-3" />
                    {snapshot.profile.email}
                  </a>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 self-start sm:self-center">
            <button
              type="button"
              onClick={() => setQrModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-2xl bg-slate-900 px-4 py-2.5 text-xs font-medium text-white shadow-sm transition hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100"
            >
              <QrCode className="h-4 w-4" />
              电子名片二维码
            </button>
          </div>
        </div>
      </section>

      {/* 最新思考与日常片羽双栏 */}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-2xl border border-white/50 bg-white/65 p-5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <FileText className="h-4 w-4 text-sky-500" />
              最新长文写作
            </h2>
            <Link
              href="/posts"
              className="text-xs text-slate-400 hover:text-sky-600 dark:hover:text-sky-400"
            >
              全部文章 →
            </Link>
          </div>

          {snapshot.latestPost ? (
            <div className="mt-3">
              <Link
                href={`/posts/${snapshot.latestPost.slug}`}
                className="group block"
              >
                <h3 className="text-base font-bold text-slate-900 transition group-hover:text-sky-600 dark:text-white dark:group-hover:text-sky-400">
                  {snapshot.latestPost.title}
                </h3>
                {snapshot.latestPost.description && (
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {snapshot.latestPost.description}
                  </p>
                )}
              </Link>
              <p className="mt-2.5 text-[11px] text-slate-400 tabular-nums">
                {snapshot.latestPost.wordCount > 0
                  ? `${snapshot.latestPost.wordCount.toLocaleString("zh-CN")} 字 · `
                  : ""}
                {snapshot.latestPost.publishedAt
                  ? new Date(snapshot.latestPost.publishedAt).toLocaleDateString(
                      "zh-CN",
                    )
                  : ""}
              </p>
            </div>
          ) : (
            <p className="mt-4 text-xs text-slate-400">暂无已发布文章</p>
          )}
        </section>

        <section className="rounded-2xl border border-white/50 bg-white/65 p-5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <MessageSquare className="h-4 w-4 text-indigo-500" />
              最近一条说说
            </h2>
            <Link
              href="/moments"
              className="text-xs text-slate-400 hover:text-sky-600 dark:hover:text-sky-400"
            >
              动态时间流 →
            </Link>
          </div>

          {snapshot.latestChatter ? (
            <div className="mt-3">
              <p className="line-clamp-3 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                {snapshot.latestChatter.content}
              </p>
              <p className="mt-2.5 flex items-center gap-2 text-[11px] text-slate-400">
                {snapshot.latestChatter.mood && (
                  <span className="rounded-full bg-slate-500/10 px-2 py-0.5 text-slate-600 dark:text-slate-300">
                    {snapshot.latestChatter.mood}
                  </span>
                )}
                {snapshot.latestChatter.createdAt && (
                  <span>
                    {new Date(snapshot.latestChatter.createdAt).toLocaleString(
                      "zh-CN",
                    )}
                  </span>
                )}
              </p>
            </div>
          ) : (
            <p className="mt-4 text-xs text-slate-400">暂无说说记录</p>
          )}
        </section>
      </div>

      {/* 在读书籍 · 在追影视 · 在玩游戏 三栏矩阵 */}
      <div className="grid gap-4 md:grid-cols-3">
        {/* 正在读的书 */}
        <section className="rounded-2xl border border-white/50 bg-white/65 p-5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <BookOpen className="h-4 w-4 text-amber-500" />
              正在读的书 ({snapshot.reading.length})
            </h2>
            <Link
              href="/library"
              className="text-xs text-slate-400 hover:text-sky-600 dark:hover:text-sky-400"
            >
              书架 →
            </Link>
          </div>

          {snapshot.reading.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">书架暂未标记「在读」书目</p>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {snapshot.reading.map((book) => (
                <li
                  key={book.id}
                  className="rounded-xl border border-slate-200/60 bg-white/70 p-2.5 dark:border-white/8 dark:bg-slate-800/50"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                      《{book.title}》
                    </span>
                    {book.percent !== null && book.percent > 0 && (
                      <span className="shrink-0 font-mono text-[11px] text-sky-600 dark:text-sky-400">
                        {book.percent}%
                      </span>
                    )}
                  </div>
                  {book.author && (
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      {book.author}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 正在追的影视 */}
        <section className="rounded-2xl border border-white/50 bg-white/65 p-5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Clapperboard className="h-4 w-4 text-rose-500" />
              正在追的影视 ({snapshot.watching.length})
            </h2>
            <Link
              href="/watch"
              className="text-xs text-slate-400 hover:text-sky-600 dark:hover:text-sky-400"
            >
              片单 →
            </Link>
          </div>

          {snapshot.watching.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">当前没有标记「在看」的剧集或电影</p>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {snapshot.watching.map((item) => (
                <li
                  key={item.id}
                  className="rounded-xl border border-slate-200/60 bg-white/70 p-2.5 dark:border-white/8 dark:bg-slate-800/50"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                      {item.title}
                    </span>
                    {item.progress && (
                      <span className="shrink-0 font-mono text-[11px] text-rose-500">
                        {item.progress}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {item.year ? `${item.year} · ` : ""}
                    {item.kind === "tv"
                      ? "剧集"
                      : item.kind === "anime"
                        ? "动画"
                        : "电影"}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 正在玩的游戏 */}
        <section className="rounded-2xl border border-white/50 bg-white/65 p-5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Gamepad2 className="h-4 w-4 text-violet-500" />
              正在玩的游戏 ({snapshot.playing.length})
            </h2>
            <Link
              href="/games"
              className="text-xs text-slate-400 hover:text-sky-600 dark:hover:text-sky-400"
            >
              游戏库 →
            </Link>
          </div>

          {snapshot.playing.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">当前暂无标记「在玩」的游戏</p>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {snapshot.playing.map((g) => (
                <li
                  key={g.id}
                  className="rounded-xl border border-slate-200/60 bg-white/70 p-2.5 dark:border-white/8 dark:bg-slate-800/50"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                      {g.title}
                    </span>
                    {g.hours > 0 && (
                      <span className="shrink-0 font-mono text-[11px] text-violet-600 dark:text-violet-400">
                        {g.hours}h
                      </span>
                    )}
                  </div>
                  {g.platform && (
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {g.platform}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* 活跃开发项目 + 关注 NBA 球队近期赛况 */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* 活跃开发项目 */}
        <section className="rounded-2xl border border-white/50 bg-white/65 p-5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <FolderGit2 className="h-4 w-4 text-teal-500" />
              活跃开发项目
            </h2>
            <Link
              href="/projects"
              className="text-xs text-slate-400 hover:text-sky-600 dark:hover:text-sky-400"
            >
              项目集 →
            </Link>
          </div>

          {snapshot.projects.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">暂无项目条目</p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {snapshot.projects.map((proj) => (
                <div
                  key={proj.id}
                  className="rounded-xl border border-slate-200/60 bg-white/75 p-3 dark:border-white/8 dark:bg-slate-800/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {proj.name}
                    </span>
                    <span className="rounded-full bg-teal-500/10 px-2 py-0.5 text-[10px] font-medium text-teal-700 dark:text-teal-300">
                      {proj.statusLabel}
                    </span>
                  </div>
                  {proj.description && (
                    <p className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">
                      {proj.description}
                    </p>
                  )}
                  {proj.techStack.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {proj.techStack.map((tech) => (
                        <span
                          key={tech}
                          className="rounded bg-slate-500/10 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:text-slate-300"
                        >
                          {tech}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 关注 NBA 球队近期赛况 */}
        <section className="rounded-2xl border border-white/50 bg-white/65 p-5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
          <div className="flex items-center justify-between">
            <h2 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Trophy className="h-4 w-4 text-orange-500" />
              关注 NBA 球队赛况
            </h2>
            <Link
              href="/nba"
              className="text-xs text-slate-400 hover:text-sky-600 dark:hover:text-sky-400"
            >
              赛程榜 →
            </Link>
          </div>

          {snapshot.nba.followedTeams.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {snapshot.nba.followedTeams.map((team) => (
                <span
                  key={team.code}
                  className="rounded-full border border-orange-500/25 bg-orange-500/10 px-2.5 py-0.5 text-[11px] font-medium text-orange-700 dark:text-orange-300"
                >
                  {team.name}
                </span>
              ))}
            </div>
          )}

          {snapshot.nba.games.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">近期暂无已同步的比赛数据</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {snapshot.nba.games.slice(0, 4).map((g) => (
                <li
                  key={g.gameId}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/60 bg-white/75 px-3 py-2 text-xs tabular-nums dark:border-white/8 dark:bg-slate-800/50"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-800 dark:text-slate-100">
                      {g.awayName} @ {g.homeName}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {new Date(g.startAt).toLocaleDateString("zh-CN", {
                        month: "numeric",
                        day: "numeric",
                      })}{" "}
                      · {g.detail || g.status}
                    </p>
                  </div>
                  <div className="shrink-0 font-mono text-sm font-bold text-slate-800 dark:text-white">
                    {g.status === "scheduled"
                      ? "未开赛"
                      : `${g.awayScore} : ${g.homeScore}`}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* 本地 QRCode 电子名片弹窗 */}
      {qrModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="数字分身电子名片二维码"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          onClick={() => setQrModalOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl border border-white/60 bg-white p-6 shadow-2xl dark:border-white/15 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {snapshot.profile.authorName} · 数字名片
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  本地离线生成 · 零第三方外站请求
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭二维码弹窗"
                onClick={() => setQrModalOpen(false)}
                className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setQrMode("url")}
                className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition ${
                  qrMode === "url"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                主页直达链接
              </button>
              <button
                type="button"
                onClick={() => setQrMode("vcard")}
                className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition ${
                  qrMode === "vcard"
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                vCard 通讯录名片
              </button>
            </div>

            <div className="mt-4 flex flex-col items-center rounded-2xl border border-slate-200/70 bg-slate-50 p-5 dark:border-white/10 dark:bg-slate-800/50">
              {qrDataUrl ? (
                <div className="rounded-2xl bg-white p-3 shadow-sm">
                  <img
                    src={qrDataUrl}
                    alt="Digital Card QR Code"
                    className="h-52 w-52"
                  />
                </div>
              ) : (
                <div className="flex h-52 w-52 items-center justify-center text-xs text-slate-400">
                  生成中…
                </div>
              )}
              <p className="mt-3 max-w-full truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {resolvedNowUrl}
              </p>
            </div>

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={handleDownloadQr}
                disabled={!qrDataUrl}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 py-2.5 text-xs font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-900"
              >
                <Download className="h-3.5 w-3.5" />
                下载 PNG
              </button>
              <button
                type="button"
                onClick={handleCopyCardUrl}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 py-2.5 text-xs font-medium text-slate-700 transition hover:border-sky-400 dark:border-white/15 dark:text-slate-200"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                    已复制链接
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    复制链接
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
