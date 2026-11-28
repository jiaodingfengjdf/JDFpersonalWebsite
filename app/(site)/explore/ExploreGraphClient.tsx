"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  Bookmark,
  Compass,
  ExternalLink,
  FileText,
  FolderGit2,
  Hash,
  Maximize2,
  Minus,
  Orbit,
  Plus,
  RotateCcw,
  Search,
  Share2,
  X,
} from "lucide-react";

export type GraphNodeKind = "post" | "topic" | "project" | "book" | "collection";

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  subtitle: string;
  excerpt: string;
  href: string;
  externalUrl?: string;
  tags?: string[];
  weight: number;
}

export interface GraphLink {
  source: string;
  target: string;
  relation: "wikilink" | "taxonomy" | "cross";
}

export interface KnowledgeGraphPayload {
  nodes: GraphNode[];
  links: GraphLink[];
  counts: {
    posts: number;
    projects: number;
    books: number;
    collections: number;
    topics: number;
    links: number;
  };
}

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  // 3D spherical coordinates (unit-ish radius around origin)
  x3: number;
  y3: number;
  z3: number;
  degree: number;
}

const KIND_META: Record<
  GraphNodeKind,
  { label: string; colorLight: string; colorDark: string; badgeClass: string }
> = {
  post: {
    label: "文章",
    colorLight: "#0284c7",
    colorDark: "#38bdf8",
    badgeClass:
      "bg-sky-500/12 text-sky-700 border-sky-500/25 dark:text-sky-300",
  },
  topic: {
    label: "主题枢纽",
    colorLight: "#64748b",
    colorDark: "#94a3b8",
    badgeClass:
      "bg-slate-500/12 text-slate-700 border-slate-500/25 dark:text-slate-300",
  },
  project: {
    label: "项目",
    colorLight: "#0d9488",
    colorDark: "#2dd4bf",
    badgeClass:
      "bg-teal-500/12 text-teal-700 border-teal-500/25 dark:text-teal-300",
  },
  book: {
    label: "书架",
    colorLight: "#d97706",
    colorDark: "#fbbf24",
    badgeClass:
      "bg-amber-500/12 text-amber-700 border-amber-500/25 dark:text-amber-300",
  },
  collection: {
    label: "收藏",
    colorLight: "#4f46e5",
    colorDark: "#818cf8",
    badgeClass:
      "bg-indigo-500/12 text-indigo-700 border-indigo-500/25 dark:text-indigo-300",
  },
};

const ALL_KINDS: GraphNodeKind[] = [
  "post",
  "topic",
  "project",
  "book",
  "collection",
];

function hashNumber(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export default function ExploreGraphClient({
  graph,
  initialQuery = "",
  pageTitle,
}: {
  graph: KnowledgeGraphPayload;
  initialQuery?: string;
  pageTitle: string;
}) {
  const [mode, setMode] = useState<"2d" | "3d">("2d");
  const [enabledKinds, setEnabledKinds] = useState<Set<GraphNodeKind>>(
    () => new Set(ALL_KINDS),
  );
  const [query, setQuery] = useState(initialQuery);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Camera state stored in ref for 60fps canvas rendering without React re-render lag
  const viewRef = useRef({
    panX: 0,
    panY: 0,
    zoom: 1,
    rotX: 0.28,
    rotY: -0.45,
    dragging: false,
    dragNodeId: null as string | null,
    moved: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
  });

  // Projected screen coordinates per frame for hit-testing
  const screenPosRef = useRef<
    Map<string, { sx: number; sy: number; r: number; depth: number }>
  >(new Map());

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const toggleKind = useCallback((kind: GraphNodeKind) => {
    setEnabledKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) {
        if (next.size > 1) next.delete(kind);
      } else {
        next.add(kind);
      }
      return next;
    });
  }, []);

  // Filter nodes & links by active module capsules
  const { filteredNodes, filteredLinks, adjacency } = useMemo(() => {
    const fNodes = graph.nodes.filter((n) => enabledKinds.has(n.kind));
    const idSet = new Set(fNodes.map((n) => n.id));
    const fLinks = graph.links.filter(
      (l) => idSet.has(l.source) && idSet.has(l.target),
    );
    const adj = new Map<string, Set<string>>();
    for (const n of fNodes) adj.set(n.id, new Set());
    for (const l of fLinks) {
      adj.get(l.source)?.add(l.target);
      adj.get(l.target)?.add(l.source);
    }
    return { filteredNodes: fNodes, filteredLinks: fLinks, adjacency: adj };
  }, [graph.nodes, graph.links, enabledKinds]);

  // Pre-build simulation nodes with deterministic 2D & Fibonacci 3D positions + initial force relaxation
  const simNodesRef = useRef<SimNode[]>([]);
  useEffect(() => {
    const total = Math.max(1, filteredNodes.length);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    const nodes: SimNode[] = filteredNodes.map((n, idx) => {
      const degree = adjacency.get(n.id)?.size ?? 0;
      const seed = hashNumber(n.id);
      const angle2d = idx * goldenAngle;
      const rad2d = 28 * Math.sqrt(idx + 1) * (0.85 + seed * 0.3);

      // Fibonacci sphere with shell stratification (hubs closer to core, leaves on outer shell)
      const yNorm = 1 - ((idx + 0.5) / total) * 2;
      const ringRadius = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
      const theta = idx * goldenAngle;
      const shellScale =
        n.kind === "topic"
          ? 165
          : degree >= 3
            ? 215
            : 265;

      return {
        ...n,
        x: Math.cos(angle2d) * rad2d,
        y: Math.sin(angle2d) * rad2d,
        vx: 0,
        vy: 0,
        x3: Math.cos(theta) * ringRadius * shellScale,
        y3: yNorm * shellScale,
        z3: Math.sin(theta) * ringRadius * shellScale,
        degree,
      };
    });

    const byId = new Map(nodes.map((n) => [n.id, n]));

    // Run synchronous warm-up force steps so initial render (and reduced-motion static layout) is already well-organized
    const warmupSteps = 95;
    for (let step = 0; step < warmupSteps; step += 1) {
      stepForce2D(nodes, filteredLinks, byId, 0.85);
    }

    simNodesRef.current = nodes;
  }, [filteredNodes, filteredLinks, adjacency]);

  // Compute 1st-degree & 2nd-degree neighbors for hovered (or selected) focus node
  const focusId = hoveredId ?? selectedId;
  const neighborHopMap = useMemo(() => {
    const hops = new Map<string, 0 | 1 | 2>();
    if (!focusId || !adjacency.has(focusId)) return hops;
    hops.set(focusId, 0);
    const first = adjacency.get(focusId) ?? new Set<string>();
    for (const n1 of first) {
      if (!hops.has(n1)) hops.set(n1, 1);
    }
    for (const n1 of first) {
      const second = adjacency.get(n1);
      if (!second) continue;
      for (const n2 of second) {
        if (!hops.has(n2)) hops.set(n2, 2);
      }
    }
    return hops;
  }, [focusId, adjacency]);

  const matchedIds = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const set = new Set<string>();
    for (const n of filteredNodes) {
      const hay = `${n.label} ${n.subtitle} ${n.excerpt} ${(n.tags ?? []).join(" ")}`.toLowerCase();
      if (hay.includes(q)) set.add(n.id);
    }
    return set;
  }, [filteredNodes, query]);

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedId) ?? null,
    [graph.nodes, selectedId],
  );

  const selectedNeighbors = useMemo(() => {
    if (!selectedNode) return [];
    const ids = adjacency.get(selectedNode.id);
    if (!ids) return [];
    return [...ids]
      .map((id) => graph.nodes.find((n) => n.id === id))
      .filter((n): n is GraphNode => Boolean(n))
      .slice(0, 12);
  }, [selectedNode, adjacency, graph.nodes]);

  const resetCamera = useCallback(() => {
    viewRef.current.panX = 0;
    viewRef.current.panY = 0;
    viewRef.current.zoom = 1;
    viewRef.current.rotX = 0.28;
    viewRef.current.rotY = -0.45;
  }, []);

  const adjustZoom = useCallback((factor: number) => {
    viewRef.current.zoom = Math.min(
      3.2,
      Math.max(0.35, viewRef.current.zoom * factor),
    );
  }, []);

  // Main Canvas render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = container.clientWidth || 800;
    let height = container.clientHeight || 560;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = container.clientWidth || 800;
      height = container.clientHeight || 560;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let rafId = 0;
    let coolAlpha = reducedMotion ? 0 : 0.25;

    const drawFrame = () => {
      const isDark = document.documentElement.classList.contains("dark");
      const nodes = simNodesRef.current;
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const cam = viewRef.current;

      if (mode === "2d" && !reducedMotion && (coolAlpha > 0.01 || cam.dragNodeId)) {
        stepForce2D(nodes, filteredLinks, byId, cam.dragNodeId ? 0.35 : coolAlpha);
        if (!cam.dragNodeId) coolAlpha *= 0.96;
      } else if (mode === "3d" && !reducedMotion && !cam.dragging && !focusId) {
        cam.rotY += 0.0018;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const cx = width / 2 + cam.panX;
      const cy = height / 2 + cam.panY;

      // Subtle architectural coordinate rings / armillary sphere guides
      if (mode === "3d") {
        const ringR = 265 * cam.zoom;
        ctx.strokeStyle = isDark
          ? "rgba(148, 163, 184, 0.09)"
          : "rgba(100, 116, 139, 0.11)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(
          cx,
          cy,
          ringR,
          Math.max(18, Math.abs(Math.sin(cam.rotX)) * ringR),
          0,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
      } else {
        ctx.strokeStyle = isDark
          ? "rgba(148, 163, 184, 0.06)"
          : "rgba(100, 116, 139, 0.07)";
        ctx.lineWidth = 1;
        for (const r of [140, 280, 420]) {
          ctx.beginPath();
          ctx.arc(cx, cy, r * cam.zoom, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Compute screen projections
      const projected = new Map<
        string,
        { sx: number; sy: number; r: number; depth: number; scale: number }
      >();
      const cosY = Math.cos(cam.rotY);
      const sinY = Math.sin(cam.rotY);
      const cosX = Math.cos(cam.rotX);
      const sinX = Math.sin(cam.rotX);
      const focal = 680;

      for (const n of nodes) {
        const baseR = Math.min(
          11,
          3.8 + n.weight * 1.4 + Math.min(4, n.degree * 0.45),
        );
        if (mode === "2d") {
          const sx = cx + n.x * cam.zoom;
          const sy = cy + n.y * cam.zoom;
          projected.set(n.id, {
            sx,
            sy,
            r: baseR * Math.sqrt(cam.zoom),
            depth: 0,
            scale: 1,
          });
        } else {
          // Rotate around Y then X
          const rx = n.x3 * cosY - n.z3 * sinY;
          const rz1 = n.x3 * sinY + n.z3 * cosY;
          const ry = n.y3 * cosX - rz1 * sinX;
          const rz = n.y3 * sinX + rz1 * cosX;
          const persp = focal / Math.max(180, focal + rz);
          const sx = cx + rx * persp * cam.zoom;
          const sy = cy + ry * persp * cam.zoom;
          projected.set(n.id, {
            sx,
            sy,
            r: baseR * persp * Math.sqrt(cam.zoom),
            depth: rz,
            scale: persp,
          });
        }
      }
      screenPosRef.current = projected;

      // Draw links
      for (const link of filteredLinks) {
        const pa = projected.get(link.source);
        const pb = projected.get(link.target);
        if (!pa || !pb) continue;

        let alpha = isDark ? 0.18 : 0.2;
        let lineWidth = link.relation === "wikilink" ? 1.5 : 0.9;
        let strokeColor = isDark ? "148, 163, 184" : "100, 116, 139";

        if (link.relation === "wikilink") {
          strokeColor = isDark ? "56, 189, 248" : "2, 132, 199";
          alpha = 0.36;
        }

        if (focusId) {
          const hopA = neighborHopMap.get(link.source);
          const hopB = neighborHopMap.get(link.target);
          if (
            (hopA === 0 && hopB === 1) ||
            (hopB === 0 && hopA === 1)
          ) {
            strokeColor = isDark ? "56, 189, 248" : "2, 132, 199";
            alpha = 0.85;
            lineWidth = 1.8;
          } else if (hopA !== undefined && hopB !== undefined) {
            alpha = 0.34;
            lineWidth = 1.1;
          } else {
            alpha = 0.04;
          }
        } else if (matchedIds) {
          if (matchedIds.has(link.source) || matchedIds.has(link.target)) {
            alpha = 0.45;
          } else {
            alpha = 0.04;
          }
        }

        if (mode === "3d") {
          const avgDepth = (pa.depth + pb.depth) / 2;
          const depthFade = Math.max(0.25, Math.min(1.15, 1 - avgDepth / 520));
          alpha *= depthFade;
        }

        ctx.strokeStyle = `rgba(${strokeColor}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        ctx.moveTo(pa.sx, pa.sy);
        ctx.lineTo(pb.sx, pb.sy);
        ctx.stroke();
      }

      // Sort nodes back-to-front in 3D mode
      const orderedNodes =
        mode === "3d"
          ? [...nodes].sort(
              (a, b) =>
                (projected.get(b.id)?.depth ?? 0) -
                (projected.get(a.id)?.depth ?? 0),
            )
          : nodes;

      // Draw nodes & selective labels
      ctx.font =
        '500 11px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textBaseline = "middle";

      for (const n of orderedNodes) {
        const p = projected.get(n.id);
        if (!p) continue;

        const meta = KIND_META[n.kind];
        const fill = isDark ? meta.colorDark : meta.colorLight;

        const hop = neighborHopMap.get(n.id);
        const isQueryMatch = matchedIds ? matchedIds.has(n.id) : false;

        let nodeAlpha = 0.92;
        if (focusId) {
          if (hop === 0) nodeAlpha = 1;
          else if (hop === 1) nodeAlpha = 0.95;
          else if (hop === 2) nodeAlpha = 0.55;
          else nodeAlpha = 0.12;
        } else if (matchedIds) {
          nodeAlpha = isQueryMatch ? 1 : 0.14;
        }

        if (mode === "3d") {
          const depthFade = Math.max(0.3, Math.min(1, 1 - p.depth / 620));
          nodeAlpha *= depthFade;
        }

        ctx.globalAlpha = nodeAlpha;

        // Focus / match halo ring
        if (hop === 0 || hop === 1 || isQueryMatch || n.id === selectedId) {
          ctx.beginPath();
          ctx.arc(p.sx, p.sy, p.r + (hop === 0 ? 5 : 3.2), 0, Math.PI * 2);
          ctx.strokeStyle = fill;
          ctx.lineWidth = hop === 0 || n.id === selectedId ? 1.8 : 1;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(p.sx, p.sy, p.r, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();

        const showLabel =
          hop === 0 ||
          hop === 1 ||
          isQueryMatch ||
          (!focusId && !matchedIds && (n.degree >= 3 || cam.zoom > 1.35));

        if (showLabel && nodeAlpha > 0.25) {
          const label =
            n.label.length > 18 ? `${n.label.slice(0, 18)}…` : n.label;
          ctx.fillStyle = isDark ? "#e2e8f0" : "#1e293b";
          ctx.fillText(label, p.sx + p.r + 5, p.sy);
        }
      }

      ctx.restore();

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();

    return () => {
      ro.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [
    mode,
    filteredNodes,
    filteredLinks,
    focusId,
    neighborHopMap,
    matchedIds,
    selectedId,
    reducedMotion,
  ]);

  // Hit-testing helper
  const findNodeAt = useCallback((clientX: number, clientY: number): string | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const [id, pos] of screenPosRef.current.entries()) {
      const hitRadius = Math.max(10, pos.r + 5);
      const dx = x - pos.sx;
      const dy = y - pos.sy;
      const d = Math.hypot(dx, dy);
      if (d <= hitRadius && d < bestDist) {
        bestDist = d;
        bestId = id;
      }
    }
    return bestId;
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const hitId = findNodeAt(e.clientX, e.clientY);
    viewRef.current.dragging = true;
    viewRef.current.dragNodeId = mode === "2d" ? hitId : null;
    viewRef.current.moved = false;
    viewRef.current.startX = e.clientX;
    viewRef.current.startY = e.clientY;
    viewRef.current.lastX = e.clientX;
    viewRef.current.lastY = e.clientY;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cam = viewRef.current;
    if (!cam.dragging) {
      const hitId = findNodeAt(e.clientX, e.clientY);
      if (hitId !== hoveredId) setHoveredId(hitId);
      return;
    }

    const dx = e.clientX - cam.lastX;
    const dy = e.clientY - cam.lastY;
    cam.lastX = e.clientX;
    cam.lastY = e.clientY;

    if (
      Math.hypot(e.clientX - cam.startX, e.clientY - cam.startY) > 4
    ) {
      cam.moved = true;
    }

    if (mode === "2d" && cam.dragNodeId) {
      const node = simNodesRef.current.find((n) => n.id === cam.dragNodeId);
      if (node) {
        node.x += dx / cam.zoom;
        node.y += dy / cam.zoom;
        node.vx = 0;
        node.vy = 0;
      }
    } else if (mode === "3d") {
      cam.rotY += dx * 0.0065;
      cam.rotX = Math.max(-1.35, Math.min(1.35, cam.rotX + dy * 0.0065));
    } else {
      cam.panX += dx;
      cam.panY += dy;
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cam = viewRef.current;
    const wasClick = !cam.moved;
    cam.dragging = false;
    cam.dragNodeId = null;

    if (wasClick) {
      const hitId = findNodeAt(e.clientX, e.clientY);
      setSelectedId(hitId);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.91;
    adjustZoom(factor);
  };

  return (
    <div className="space-y-4">
      {/* 顶部标题与 2D/3D 模式切换 */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900 dark:text-white md:text-3xl">
            <Compass className="h-6 w-6 text-sky-500" />
            {pageTitle}
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            全站共 {graph.nodes.length} 个知识节点 · {graph.counts.links} 条双链与主题连接 · 悬停透视二阶邻居网络
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {query.trim() && (
            <Link
              href={`/search?q=${encodeURIComponent(query.trim())}`}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white/70 px-3 py-1.5 text-xs text-slate-600 hover:border-sky-400 hover:text-sky-600 dark:border-white/10 dark:bg-slate-900/70 dark:text-slate-300"
            >
              全文检索「{query.trim().slice(0, 12)}」
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          )}

          <div
            role="group"
            aria-label="星图投影维度切换"
            className="inline-flex rounded-xl border border-slate-200/80 bg-white/70 p-1 backdrop-blur-md dark:border-white/10 dark:bg-slate-900/70"
          >
            <button
              type="button"
              onClick={() => setMode("2d")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === "2d"
                  ? "bg-slate-900 text-white shadow-sm dark:bg-white dark:text-slate-900"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              }`}
            >
              <Share2 className="h-3.5 w-3.5" />
              2D 力导向星图
            </button>
            <button
              type="button"
              onClick={() => setMode("3d")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === "3d"
                  ? "bg-slate-900 text-white shadow-sm dark:bg-white dark:text-slate-900"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              }`}
            >
              <Orbit className="h-3.5 w-3.5" />
              3D 深空球面星系
            </button>
          </div>
        </div>
      </header>

      {/* 模块过滤胶囊与关键词高亮框 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-white/50 bg-white/65 px-3.5 py-2.5 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65">
        <div className="flex flex-wrap items-center gap-1.5">
          {ALL_KINDS.map((kind) => {
            const active = enabledKinds.has(kind);
            const meta = KIND_META[kind];
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                onClick={() => toggleKind(kind)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? meta.badgeClass
                    : "border-slate-200/60 bg-transparent text-slate-400 opacity-60 dark:border-white/10"
                }`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: meta.colorLight }}
                />
                {meta.label}
              </button>
            );
          })}
        </div>

        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="高亮搜索节点标题或标签…"
            aria-label="搜索星图节点"
            className="h-8 w-52 rounded-full border border-slate-200/80 bg-white/80 pl-8 pr-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-sky-400 focus:outline-none dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-100 sm:w-64"
          />
          {query && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setQuery("")}
              className="absolute right-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 星图画布容器 + 玻璃态节点详情预览卡 */}
      <div
        ref={containerRef}
        className="relative h-[540px] w-full overflow-hidden rounded-3xl border border-white/50 bg-gradient-to-b from-slate-50/90 to-white/85 shadow-sm backdrop-blur-2xl dark:border-white/10 dark:from-slate-950/90 dark:to-slate-900/85 sm:h-[620px]"
      >
        {filteredNodes.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-400">
            当前筛选条件下暂无节点数据
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => setHoveredId(null)}
            onWheel={handleWheel}
            className={`h-full w-full touch-none ${
              hoveredId ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
            }`}
          />
        )}

        {/* 左下角交互提示 */}
        <div className="pointer-events-none absolute bottom-3.5 left-4 hidden rounded-full border border-slate-200/70 bg-white/75 px-3 py-1 text-[11px] text-slate-500 backdrop-blur-md dark:border-white/10 dark:bg-slate-900/75 dark:text-slate-400 sm:block">
          {mode === "3d"
            ? "拖拽旋转球面星系 · 滚轮缩放 · 点击节点开启详情卡"
            : "拖拽节点或平移画布 · 滚轮缩放 · 悬停高亮二阶关联"}
        </div>

        {/* 右下角缩放与复位控件 */}
        <div className="absolute bottom-3.5 right-4 flex items-center gap-1.5">
          <button
            type="button"
            aria-label="放大星图"
            onClick={() => adjustZoom(1.2)}
            className="grid h-8 w-8 place-items-center rounded-xl border border-slate-200/80 bg-white/80 text-slate-600 shadow-sm backdrop-blur-md hover:border-sky-400 hover:text-sky-600 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-300"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="缩小星图"
            onClick={() => adjustZoom(0.84)}
            className="grid h-8 w-8 place-items-center rounded-xl border border-slate-200/80 bg-white/80 text-slate-600 shadow-sm backdrop-blur-md hover:border-sky-400 hover:text-sky-600 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-300"
          >
            <Minus className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="复位视角"
            onClick={resetCamera}
            className="inline-flex h-8 items-center gap-1 rounded-xl border border-slate-200/80 bg-white/80 px-2.5 text-xs text-slate-600 shadow-sm backdrop-blur-md hover:border-sky-400 hover:text-sky-600 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-300"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            复位
          </button>
        </div>

        {/* 点击弹出的玻璃态节点详情预览卡 */}
        {selectedNode && (
          <aside
            aria-label="节点详情预览"
            className="absolute right-4 top-4 z-20 w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-white/60 bg-white/88 p-4 shadow-xl backdrop-blur-2xl dark:border-white/15 dark:bg-slate-900/90"
          >
            <div className="flex items-start justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  KIND_META[selectedNode.kind].badgeClass
                }`}
              >
                <KindIcon kind={selectedNode.kind} />
                {KIND_META[selectedNode.kind].label}
              </span>
              <button
                type="button"
                aria-label="关闭详情卡"
                onClick={() => setSelectedId(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-500/10 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <h2 className="mt-2.5 text-base font-bold leading-snug text-slate-900 dark:text-white">
              {selectedNode.label}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {selectedNode.subtitle}
            </p>

            {selectedNode.excerpt && (
              <p className="mt-2.5 line-clamp-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {selectedNode.excerpt}
              </p>
            )}

            {selectedNeighbors.length > 0 && (
              <div className="mt-3 border-t border-slate-200/70 pt-2.5 dark:border-white/10">
                <p className="mb-1.5 text-[11px] font-medium text-slate-400">
                  直连节点 ({selectedNeighbors.length})
                </p>
                <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                  {selectedNeighbors.map((nb) => (
                    <button
                      key={nb.id}
                      type="button"
                      onClick={() => setSelectedId(nb.id)}
                      className="max-w-full truncate rounded-lg border border-slate-200/70 bg-slate-50/80 px-2 py-0.5 text-[11px] text-slate-600 hover:border-sky-400 hover:text-sky-600 dark:border-white/10 dark:bg-slate-800/70 dark:text-slate-300"
                    >
                      {nb.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              <Link
                href={selectedNode.href}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                直达对应页面
              </Link>
              {selectedNode.externalUrl && (
                <a
                  href={selectedNode.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 px-3 py-2 text-xs font-medium text-slate-700 hover:border-sky-400 hover:text-sky-600 dark:border-white/15 dark:text-slate-200"
                >
                  外链
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function KindIcon({ kind }: { kind: GraphNodeKind }) {
  switch (kind) {
    case "post":
      return <FileText className="h-3 w-3" />;
    case "project":
      return <FolderGit2 className="h-3 w-3" />;
    case "book":
      return <BookOpen className="h-3 w-3" />;
    case "collection":
      return <Bookmark className="h-3 w-3" />;
    default:
      return <Hash className="h-3 w-3" />;
  }
}

function stepForce2D(
  nodes: SimNode[],
  links: GraphLink[],
  byId: Map<string, SimNode>,
  alpha: number,
) {
  const nLen = nodes.length;
  // Pairwise repulsion (bounded for speed)
  for (let i = 0; i < nLen; i += 1) {
    const a = nodes[i]!;
    // Gentle centering pull
    a.vx -= a.x * 0.004 * alpha;
    a.vy -= a.y * 0.004 * alpha;

    for (let j = i + 1; j < nLen; j += 1) {
      const b = nodes[j]!;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const distSq = dx * dx + dy * dy + 40;
      if (distSq > 90000) continue;
      const force = (460 * alpha) / distSq;
      const dist = Math.sqrt(distSq);
      dx /= dist;
      dy /= dist;
      a.vx -= dx * force;
      a.vy -= dy * force;
      b.vx += dx * force;
      b.vy += dy * force;
    }
  }

  // Spring attraction along edges
  for (const l of links) {
    const a = byId.get(l.source);
    const b = byId.get(l.target);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const targetDist = l.relation === "wikilink" ? 78 : 96;
    const k = (dist - targetDist) * 0.022 * alpha;
    const fx = (dx / dist) * k;
    const fy = (dy / dist) * k;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }

  for (const n of nodes) {
    n.vx *= 0.78;
    n.vy *= 0.78;
    n.x += Math.max(-14, Math.min(14, n.vx));
    n.y += Math.max(-14, Math.min(14, n.vy));
  }
}
