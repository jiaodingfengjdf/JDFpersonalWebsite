import type { Metadata } from "next";
import { desc, eq } from "drizzle-orm";
import { interestModuleByHref, type InterestModule } from "@/lib/interest-modules";
import { buildInterestMetadata } from "@/lib/page-metadata";
import { getDb } from "@/server/db/client";
import {
  category,
  collectionItem,
  libraryBook,
  post,
  postTag,
  project,
  tag,
} from "@/server/db/schema";
import { loadSiteSettings } from "@/server/modules/site-settings";
import ExploreGraphClient, {
  type GraphLink,
  type GraphNode,
  type KnowledgeGraphPayload,
} from "./ExploreGraphClient";

export const revalidate = 60;

function requireModule(href: string): InterestModule {
  const entry = interestModuleByHref(href);
  if (!entry) throw new Error(`Missing interest module: ${href}`);
  return entry;
}

const MODULE = requireModule("/explore");

export async function generateMetadata(): Promise<Metadata> {
  const { profile } = await loadSiteSettings();
  return buildInterestMetadata({
    title: `${MODULE.pageTitle} · ${profile.siteTitle}`,
    description: MODULE.description,
    path: MODULE.href,
    indexable: MODULE.indexable,
  });
}

/**
 * 从 Markdown 正文提取 `[[slug]]` 或 `[[slug|显示名]]` 站内双链目标（跳过代码块与行内代码）。
 */
function extractWikiLinkSlugs(markdown: string): string[] {
  if (!markdown) return [];
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ");
  const found = new Set<string>();
  const regex = /\[\[([^\]|#\n]+?)(?:\|[^\]\n]+?)?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stripped)) !== null) {
    const slug = match[1]?.trim();
    if (slug) found.add(slug);
  }
  return [...found];
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function buildKnowledgeGraph(): Promise<KnowledgeGraphPayload> {
  const db = getDb();

  const [posts, categories, postTags, tags, projects, books, collections] =
    await Promise.all([
      db
        .select({
          id: post.id,
          title: post.title,
          slug: post.slug,
          description: post.description,
          content: post.content,
          categoryId: post.categoryId,
          views: post.views,
          wordCount: post.wordCount,
        })
        .from(post)
        .where(eq(post.status, "published"))
        .orderBy(desc(post.publishedAt), desc(post.id))
        .limit(160),
      db
        .select({
          id: category.id,
          name: category.name,
          slug: category.slug,
        })
        .from(category),
      db
        .select({
          postId: postTag.postId,
          tagId: postTag.tagId,
        })
        .from(postTag),
      db
        .select({
          id: tag.id,
          name: tag.name,
          slug: tag.slug,
        })
        .from(tag),
      db
        .select({
          id: project.id,
          name: project.name,
          slug: project.slug,
          description: project.description,
          techStack: project.techStack,
          statusLabel: project.statusLabel,
          linkGithub: project.linkGithub,
          linkLive: project.linkLive,
        })
        .from(project)
        .orderBy(desc(project.isFeatured), desc(project.id))
        .limit(60),
      db
        .select({
          id: libraryBook.id,
          title: libraryBook.title,
          author: libraryBook.author,
          category: libraryBook.category,
          status: libraryBook.status,
          rating: libraryBook.rating,
          note: libraryBook.note,
        })
        .from(libraryBook)
        .orderBy(desc(libraryBook.updatedAt))
        .limit(80),
      db
        .select({
          id: collectionItem.id,
          kind: collectionItem.kind,
          title: collectionItem.title,
          url: collectionItem.url,
          author: collectionItem.author,
          tags: collectionItem.tags,
          note: collectionItem.note,
        })
        .from(collectionItem)
        .where(eq(collectionItem.isPublic, 1))
        .orderBy(desc(collectionItem.createdAt))
        .limit(80),
    ]);

  const nodesMap = new Map<string, GraphNode>();
  const links: GraphLink[] = [];
  const linkKeys = new Set<string>();

  function ensureTopicNode(label: string, hrefHint?: string): string {
    const normalized = label.trim().toLowerCase();
    const nodeId = `topic:${normalized}`;
    if (!nodesMap.has(nodeId)) {
      nodesMap.set(nodeId, {
        id: nodeId,
        kind: "topic",
        label: label.trim(),
        subtitle: "主题 / 标签枢纽",
        excerpt: `连接站内与「${label.trim()}」相关的文章、项目、藏书与灵感收藏。`,
        href: hrefHint ?? `/posts?tag=${encodeURIComponent(label.trim())}`,
        weight: 1,
      });
    } else {
      const existing = nodesMap.get(nodeId)!;
      existing.weight += 0.5;
    }
    return nodeId;
  }

  function addLink(source: string, target: string, relation: GraphLink["relation"]) {
    if (source === target) return;
    const [a, b] = source < target ? [source, target] : [target, source];
    const dedupKey = `${a}::${b}::${relation}`;
    if (linkKeys.has(dedupKey)) return;
    linkKeys.add(dedupKey);
    links.push({ source, target, relation });
  }

  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const tagById = new Map(tags.map((t) => [t.id, t]));
  const tagsByPostId = new Map<number, string[]>();
  for (const pt of postTags) {
    const t = tagById.get(pt.tagId);
    if (!t) continue;
    const list = tagsByPostId.get(pt.postId) ?? [];
    list.push(t.name);
    tagsByPostId.set(pt.postId, list);
  }

  const postNodeIdBySlug = new Map<string, string>();
  for (const p of posts) {
    const nodeId = `post:${p.slug}`;
    postNodeIdBySlug.set(p.slug, nodeId);
    const catName = p.categoryId ? categoryById.get(p.categoryId)?.name : undefined;
    const pTags = tagsByPostId.get(p.id) ?? [];
    nodesMap.set(nodeId, {
      id: nodeId,
      kind: "post",
      label: p.title,
      subtitle: [catName, p.wordCount ? `${p.wordCount} 字` : null]
        .filter(Boolean)
        .join(" · ") || "专栏文章",
      excerpt: (p.description || "").slice(0, 140),
      href: `/posts/${p.slug}`,
      tags: pTags,
      weight: Math.min(4, 1.4 + Math.log10((p.views ?? 0) + 10) * 0.6),
    });

    if (catName) {
      const topicId = ensureTopicNode(
        catName,
        `/posts?category=${encodeURIComponent(catName)}`,
      );
      addLink(nodeId, topicId, "taxonomy");
    }
    for (const tagName of pTags.slice(0, 6)) {
      const topicId = ensureTopicNode(
        tagName,
        `/posts?tag=${encodeURIComponent(tagName)}`,
      );
      addLink(nodeId, topicId, "taxonomy");
    }
  }

  // Wiki-links (`[[slug]]`) between published posts
  for (const p of posts) {
    const fromId = `post:${p.slug}`;
    const wikiSlugs = extractWikiLinkSlugs(p.content ?? "");
    for (const targetSlug of wikiSlugs) {
      const targetNodeId = postNodeIdBySlug.get(targetSlug);
      if (targetNodeId) {
        addLink(fromId, targetNodeId, "wikilink");
      }
    }
  }

  // Projects
  for (const proj of projects) {
    const nodeId = `project:${proj.slug}`;
    const stack = parseJsonStringArray(proj.techStack);
    nodesMap.set(nodeId, {
      id: nodeId,
      kind: "project",
      label: proj.name,
      subtitle: proj.statusLabel || "开源 / 独立项目",
      excerpt: (proj.description || "").slice(0, 140),
      href: "/projects",
      externalUrl: proj.linkLive || proj.linkGithub || undefined,
      tags: stack,
      weight: 2.1,
    });

    for (const tech of stack.slice(0, 5)) {
      const topicId = ensureTopicNode(tech, `/search?q=${encodeURIComponent(tech)}`);
      addLink(nodeId, topicId, "cross");
    }
  }

  // Library books
  for (const book of books) {
    const nodeId = `book:${book.id}`;
    const statusText =
      book.status === "done"
        ? "已读完"
        : book.status === "reading"
          ? "正在阅读"
          : "书架藏书";
    nodesMap.set(nodeId, {
      id: nodeId,
      kind: "book",
      label: `《${book.title}》`,
      subtitle: [book.author, statusText].filter(Boolean).join(" · "),
      excerpt: (book.note || "").slice(0, 140),
      href: "/library",
      tags: book.category ? [book.category] : [],
      weight: book.status === "reading" ? 1.9 : 1.5,
    });

    if (book.category) {
      const topicId = ensureTopicNode(
        book.category,
        `/library?category=${encodeURIComponent(book.category)}`,
      );
      addLink(nodeId, topicId, "cross");
    }
  }

  // Public collection items
  for (const col of collections) {
    const nodeId = `collection:${col.id}`;
    const colTags = parseJsonStringArray(col.tags);
    nodesMap.set(nodeId, {
      id: nodeId,
      kind: "collection",
      label: col.title,
      subtitle: [col.author, `收藏 · ${col.kind}`].filter(Boolean).join(" · "),
      excerpt: (col.note || "").slice(0, 140),
      href: "/bookmark",
      externalUrl: col.url || undefined,
      tags: colTags,
      weight: 1.3,
    });

    for (const tagName of colTags.slice(0, 4)) {
      const topicId = ensureTopicNode(tagName, `/bookmark`);
      addLink(nodeId, topicId, "cross");
    }
  }

  const nodes = [...nodesMap.values()];
  return {
    nodes,
    links,
    counts: {
      posts: posts.length,
      projects: projects.length,
      books: books.length,
      collections: collections.length,
      topics: nodes.filter((n) => n.kind === "topic").length,
      links: links.length,
    },
  };
}

export default async function ExplorePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const [{ q }, graph] = await Promise.all([
    searchParams,
    buildKnowledgeGraph().catch(
      (): KnowledgeGraphPayload => ({
        nodes: [],
        links: [],
        counts: {
          posts: 0,
          projects: 0,
          books: 0,
          collections: 0,
          topics: 0,
          links: 0,
        },
      }),
    ),
  ]);
  const initialQuery = (Array.isArray(q) ? q[0] : q)?.slice(0, 80) ?? "";

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 relative z-10 sm:px-6 lg:px-8">
      <ExploreGraphClient
        graph={graph}
        initialQuery={initialQuery}
        pageTitle={MODULE.pageTitle}
      />
    </div>
  );
}
