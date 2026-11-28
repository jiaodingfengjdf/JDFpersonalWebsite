import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "@/server/db/migrate";
import { openDatabase, type DatabaseConnection } from "@/server/db/open";
import * as schema from "@/server/db/schema";
import {
  createReportsService,
  formatIsoWeekKey,
  handleReportsAdminAction,
  resolvePeriodBounds,
  sanitizePublicMetrics,
} from "./service";

let directory: string;
let connection: DatabaseConnection;
let db: BetterSQLite3Database<typeof schema>;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kirameku-reports-"));
  connection = openDatabase(path.join(directory, "test.db"));
  runMigrations(connection);
  db = drizzle(connection, { schema });
});

afterEach(() => {
  connection?.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("reports period calculation & privacy redaction", () => {
  it("computes ISO week and annual boundaries accurately in Asia/Shanghai", () => {
    // 2026-11-28 15:00 +08:00 -> Saturday of 2026-W48
    const sample = Date.parse("2026-11-28T07:00:00Z");
    expect(formatIsoWeekKey(sample)).toBe("2026-W48");

    const weekBounds = resolvePeriodBounds("2026-W48", "weekly");
    expect(weekBounds.kind).toBe("weekly");
    // 2026-11-23 00:00:00 +08:00 == 2026-11-22T16:00:00Z
    expect(new Date(weekBounds.startMs).toISOString()).toBe("2026-11-22T16:00:00.000Z");
    expect(new Date(weekBounds.endMs).toISOString()).toBe("2026-11-29T16:00:00.000Z");
    expect(weekBounds.rangeLabel).toBe("11.23 — 11.29");

    const yearBounds = resolvePeriodBounds("2026", "annual");
    expect(yearBounds.kind).toBe("annual");
    expect(new Date(yearBounds.startMs).toISOString()).toBe("2025-12-31T16:00:00.000Z");
    expect(new Date(yearBounds.endMs).toISOString()).toBe("2026-12-31T16:00:00.000Z");
  });

  it("aggregates cross-module metrics and strictly redacts RMB amounts for public views", async () => {
    const inWeekMs = Date.parse("2026-11-25T04:00:00Z"); // 2026-11-25 12:00 +08:00 (inside 2026-W48)
    const inWeekDate = new Date(inWeekMs);

    // 1. Post & Chatter
    await db.insert(schema.post).values({
      title: "Architecture of Personal Agents",
      slug: "personal-agents",
      content: "Deep dive into memory systems.",
      status: "published",
      wordCount: 3200,
      views: 128,
      publishedAt: inWeekDate,
      createdAt: inWeekDate,
      updatedAt: inWeekDate,
    });
    await db.insert(schema.chatter).values({
      content: "Late autumn reading session.",
      status: "published",
      createdAt: inWeekDate,
      updatedAt: inWeekDate,
    });

    // 2. Library, Watch, Games, Collection, Market
    await db.insert(schema.libraryBook).values([
      {
        title: "Designing Data-Intensive Applications",
        author: "Martin Kleppmann",
        fileUrl: "/uploads/ddia.epub",
        status: "reading",
        rating: 5,
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      },
      {
        title: "The Pragmatic Programmer",
        author: "Andy Hunt",
        fileUrl: "/uploads/pp.epub",
        status: "done",
        rating: 5,
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      },
    ]);
    await db.insert(schema.watchItem).values({
      kind: "movie",
      title: "Oppenheimer",
      status: "done",
      rating: 5,
      createdAt: inWeekDate,
      updatedAt: inWeekDate,
    });
    await db.insert(schema.gameItem).values({
      title: "Baldur's Gate 3",
      platform: "PC",
      status: "playing",
      hours: 14.5,
      startedAt: inWeekMs,
      createdAt: inWeekDate,
      updatedAt: inWeekDate,
    });
    await db.insert(schema.collectionItem).values({
      kind: "link",
      title: "Linear Method",
      url: "https://linear.app/method",
      isPublic: 1,
      createdAt: inWeekDate,
      updatedAt: inWeekDate,
    });
    await db.delete(schema.marketWatch);
    await db.insert(schema.marketWatch).values([
      {
        kind: "stock",
        code: "600036",
        name: "招商银行",
        market: "cn",
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      },
      {
        kind: "stock",
        code: "NVDA",
        name: "英伟达",
        market: "us",
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      },
    ]);

    // 3. Private Ledger: Income 24,680 CNY, Expense 6,170 CNY (Food 3,702 + Books 2,468) -> Savings Rate 75%
    const [acct] = await db
      .insert(schema.ledgerAccount)
      .values({
        name: "招商银行储蓄卡",
        kind: "bank",
        initialBalance: 54321,
        currency: "CNY",
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      })
      .returning({ id: schema.ledgerAccount.id });

    const [salaryCat, foodCat, bookCat] = await db
      .insert(schema.ledgerCategory)
      .values([
        { name: "薪资", kind: "income", createdAt: inWeekDate, updatedAt: inWeekDate },
        { name: "餐饮", kind: "expense", createdAt: inWeekDate, updatedAt: inWeekDate },
        { name: "购书", kind: "expense", createdAt: inWeekDate, updatedAt: inWeekDate },
      ])
      .returning({ id: schema.ledgerCategory.id });

    await db.insert(schema.ledgerTxn).values([
      {
        accountId: acct!.id,
        categoryId: salaryCat!.id,
        kind: "income",
        amount: 24680,
        occurredAt: inWeekMs,
        merchant: "Company",
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      },
      {
        accountId: acct!.id,
        categoryId: foodCat!.id,
        kind: "expense",
        amount: 3702,
        occurredAt: inWeekMs,
        merchant: "Bistro",
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      },
      {
        accountId: acct!.id,
        categoryId: bookCat!.id,
        kind: "expense",
        amount: 2468,
        occurredAt: inWeekMs,
        merchant: "Bookstore",
        createdAt: inWeekDate,
        updatedAt: inWeekDate,
      },
    ]);

    const service = createReportsService(db);
    const weekly = await service.getPublicPeriodReport("2026-W48", "weekly");

    expect(weekly.metrics.posts.publishedCount).toBe(1);
    expect(weekly.metrics.posts.totalWords).toBe(3200);
    expect(weekly.metrics.chatters.count).toBe(1);
    expect(weekly.metrics.library.readingCount).toBe(1);
    expect(weekly.metrics.library.finishedCount).toBe(1);
    expect(weekly.metrics.watch.watchedCount).toBe(1);
    expect(weekly.metrics.games.playingCount).toBe(1);
    expect(weekly.metrics.games.totalHours).toBe(14.5);
    expect(weekly.metrics.collections.addedCount).toBe(1);
    expect(weekly.metrics.market.trackedCount).toBe(2);

    // Public ledger MUST only expose savingsRatePct & expenseStructure sharePct
    expect(weekly.metrics.ledger.savingsRatePct).toBe(75);
    expect(weekly.metrics.ledger.expenseStructure).toEqual([
      { category: "餐饮", sharePct: 60 },
      { category: "购书", sharePct: 40 },
    ]);

    // Strict redaction assertion: serialized public payload contains NO raw RMB amounts (24680, 6170, 3702, 2468, 18510)
    const serializedPublic = JSON.stringify(weekly);
    expect(serializedPublic).not.toContain("24680");
    expect(serializedPublic).not.toContain("24,680");
    expect(serializedPublic).not.toContain("18510");
    expect(serializedPublic).not.toContain("3702");
    expect(weekly.metrics.ledger).not.toHaveProperty("income");
    expect(weekly.metrics.ledger).not.toHaveProperty("expense");
    expect(weekly.metrics.ledger).not.toHaveProperty("net");

    // Admin private ledger query returns full exact RMB amounts
    const adminLedger = await service.getAdminPrivateLedger("2026-W48", "weekly");
    expect(adminLedger.income).toBe(24680);
    expect(adminLedger.expense).toBe(6170);
    expect(adminLedger.net).toBe(18510);
    expect(adminLedger.savingsRatePct).toBe(75);
    expect(adminLedger.byCategory[0]).toEqual({
      category: "餐饮",
      amount: 3702,
      sharePct: 60,
    });
  });

  it("strips any leaked amount keys via sanitizePublicMetrics", () => {
    const dirty = {
      ledger: {
        txCount: 4,
        income: 88888,
        expense: 12345,
        net: 76543,
        savingsRatePct: 86.1,
        expenseStructure: [
          { category: "数码", amount: 12345, sharePct: 100 },
        ],
      },
    };
    const cleaned = sanitizePublicMetrics(dirty);
    const json = JSON.stringify(cleaned);
    expect(json).not.toContain("88888");
    expect(json).not.toContain("12345");
    expect(json).not.toContain("76543");
    expect(cleaned.ledger.savingsRatePct).toBe(86.1);
    expect(cleaned.ledger.expenseStructure).toEqual([
      { category: "数码", sharePct: 100 },
    ]);
  });

  it("generates AI commentary, archives life_report, and optionally pushes to Feishu", async () => {
    const notifySpy = vi.fn().mockResolvedValue({
      eventKey: "manual",
      sent: true,
      outcomes: [{ channel: "feishu", ok: true, duration_ms: 42 }],
    });
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          content: [
            {
              type: "text",
              text: "本周保持了稳健的写作与阅读节奏，储蓄率维持在健康区间。",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const service = createReportsService(db, {
      fetchImpl: fetchSpy as unknown as typeof fetch,
      loadRuntimeConfig: async () => ({
        baseUrl: "https://api.deepseek.com",
        apiKey: "sk-test-key",
        imageBaseUrl: "",
        imageApiKey: "",
        model: "deepseek-flash",
        systemPrompt: "",
        mockMode: false,
      }),
      notify: notifySpy,
    });

    const generated = await service.generateAndSaveReport({
      periodKey: "2026-W48",
      kind: "weekly",
      pushFeishu: true,
    });

    expect(generated.aiSource).toBe("deepseek");
    expect(generated.pushed).toBe(true);
    expect(generated.report.archived).toBe(true);
    expect(generated.report.narrative).toContain("稳健的写作与阅读节奏");
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: "manual",
        level: "info",
        force: true,
        channels: ["feishu"],
      }),
    );

    const bundle = await service.getPublicBundle(Date.parse("2026-11-28T07:00:00Z"));
    expect(bundle.archive).toHaveLength(1);
    expect(bundle.archive[0]?.periodKey).toBe("2026-W48");

    // Admin action proxy handler works cleanly
    const adminResp = (await handleReportsAdminAction(
      { action: "admin-ledger", weekKey: "2026-W48", yearKey: "2026" },
      db,
    )) as { ok: boolean };
    expect(adminResp.ok).toBe(true);
  });
});
