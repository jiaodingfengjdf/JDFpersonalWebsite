import { desc, eq } from "drizzle-orm";
import { getDb, getLibsqlClient, isTursoConfigured } from "@/server/db/client";
import { investmentMemo } from "@/server/db/schema";
import type { AppDatabase } from "@/server/db/types";
import { errors } from "@/server/http/errors";

export type InvestmentMemoAction = "buy" | "sell" | "watch" | "note";

export interface InvestmentMemoView {
  id: number;
  watch_id: number;
  action: InvestmentMemoAction;
  price: number | null;
  note: string;
  post_slug: string;
  occurred_at: number;
  created_at: number;
}

let memoTableEnsured = false;
let memoTableEnsuring: Promise<void> | null = null;

export async function ensureMemoTableOnTurso(): Promise<void> {
  if (memoTableEnsured || !isTursoConfigured()) return;
  if (memoTableEnsuring) return memoTableEnsuring;
  memoTableEnsuring = (async () => {
    const client = getLibsqlClient();
    await client.batch(
      [
        `CREATE TABLE IF NOT EXISTS "investment_memo" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
          "watch_id" INTEGER NOT NULL,
          "action" TEXT NOT NULL DEFAULT 'note',
          "price" REAL,
          "note" TEXT NOT NULL,
          "post_slug" TEXT NOT NULL DEFAULT '',
          "occurred_at" INTEGER NOT NULL,
          "created_at" INTEGER NOT NULL
        )`,
        'CREATE INDEX IF NOT EXISTS "idx_investment_memo_watch" ON "investment_memo" ("watch_id", "occurred_at")',
      ],
      "write",
    );
    memoTableEnsured = true;
  })().finally(() => {
    memoTableEnsuring = null;
  });
  return memoTableEnsuring;
}

function normalizeAction(raw: unknown): InvestmentMemoAction {
  if (raw === "buy" || raw === "sell" || raw === "watch" || raw === "note") {
    return raw;
  }
  return "note";
}

function toView(row: typeof investmentMemo.$inferSelect): InvestmentMemoView {
  return {
    id: row.id,
    watch_id: row.watchId,
    action: normalizeAction(row.action),
    price: typeof row.price === "number" && Number.isFinite(row.price) ? row.price : null,
    note: row.note,
    post_slug: row.postSlug ?? "",
    occurred_at: row.occurredAt,
    created_at: row.createdAt,
  };
}

export async function listInvestmentMemos(
  watchId?: number,
  db: AppDatabase = getDb(),
): Promise<InvestmentMemoView[]> {
  await ensureMemoTableOnTurso();
  const query = db
    .select()
    .from(investmentMemo)
    .orderBy(desc(investmentMemo.occurredAt), desc(investmentMemo.id))
    .limit(200);
  const rows =
    typeof watchId === "number" && Number.isFinite(watchId)
      ? await db
          .select()
          .from(investmentMemo)
          .where(eq(investmentMemo.watchId, watchId))
          .orderBy(desc(investmentMemo.occurredAt), desc(investmentMemo.id))
          .limit(100)
      : await query;
  return rows.map(toView);
}

export async function addInvestmentMemo(
  input: {
    watchId: number;
    action?: unknown;
    price?: unknown;
    note: string;
    postSlug?: string;
    occurredAt?: number;
  },
  db: AppDatabase = getDb(),
): Promise<InvestmentMemoView> {
  await ensureMemoTableOnTurso();
  const watchId = Math.round(Number(input.watchId));
  if (!Number.isFinite(watchId) || watchId <= 0) {
    throw errors.badRequest("请选择有效的自选标的");
  }
  const note = String(input.note ?? "").trim().slice(0, 1000);
  if (!note) {
    throw errors.badRequest("复盘笔记内容不能为空");
  }
  const rawPrice =
    input.price === "" || input.price === null || input.price === undefined
      ? null
      : Number(input.price);
  const price =
    rawPrice !== null && Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;
  const postSlug = String(input.postSlug ?? "")
    .trim()
    .replace(/^\/posts\//, "")
    .slice(0, 160);
  const now = Date.now();
  const occurredAt =
    typeof input.occurredAt === "number" && Number.isFinite(input.occurredAt)
      ? input.occurredAt
      : now;

  const [inserted] = await db
    .insert(investmentMemo)
    .values({
      watchId,
      action: normalizeAction(input.action),
      price,
      note,
      postSlug,
      occurredAt,
      createdAt: now,
    })
    .returning();

  if (!inserted) {
    throw errors.internal("保存投研复盘笔记失败");
  }
  return toView(inserted);
}

export async function removeInvestmentMemo(
  id: number,
  db: AppDatabase = getDb(),
): Promise<{ ok: true; id: number }> {
  await ensureMemoTableOnTurso();
  const cleanId = Math.round(Number(id));
  if (!Number.isFinite(cleanId) || cleanId <= 0) {
    throw errors.badRequest("无效的复盘笔记 ID");
  }
  await db.delete(investmentMemo).where(eq(investmentMemo.id, cleanId));
  return { ok: true, id: cleanId };
}

export async function handleMemosAdminAction(
  body: Record<string, unknown>,
  db: AppDatabase = getDb(),
): Promise<unknown> {
  const mode = typeof body.mode === "string" ? body.mode : "add";
  if (mode === "list") {
    const watchId = body.watchId !== undefined ? Number(body.watchId) : undefined;
    return { memos: await listInvestmentMemos(watchId, db) };
  }
  if (mode === "delete") {
    return removeInvestmentMemo(Number(body.id), db);
  }
  const memo = await addInvestmentMemo(
    {
      watchId: Number(body.watchId),
      action: body.action,
      price: body.price,
      note: typeof body.note === "string" ? body.note : "",
      postSlug: typeof body.postSlug === "string" ? body.postSlug : "",
      occurredAt:
        typeof body.occurredAt === "number" ? body.occurredAt : undefined,
    },
    db,
  );
  return { ok: true, memo };
}
