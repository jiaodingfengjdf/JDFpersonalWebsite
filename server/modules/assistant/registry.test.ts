import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "@/server/db/migrate";
import { openDatabase, type DatabaseConnection } from "@/server/db/open";
import * as schema from "@/server/db/schema";
import {
  confirmServerTool,
  executeServerTool,
  getCloudState,
  listServerToolSchemas,
  signProposalToken,
  syncCloudState,
} from "./index";

let directory: string;
let connection: DatabaseConnection;
let db: BetterSQLite3Database<typeof schema>;

const adminActor = { id: 1, username: "admin" };

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kirameku-assistant-registry-"));
  connection = openDatabase(path.join(directory, "test.db"));
  runMigrations(connection);
  db = drizzle(connection, { schema });
});

afterEach(() => {
  connection?.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("assistant server tool registry & two-phase confirmation", () => {
  it("exposes all 11 full-site tools with accurate write flags", () => {
    const schemas = listServerToolSchemas();
    expect(schemas).toHaveLength(11);

    const readTools = schemas.filter((s) => !s.write).map((s) => s.name);
    const writeTools = schemas.filter((s) => s.write).map((s) => s.name);

    expect(readTools).toEqual([
      "site_overview",
      "site_search",
      "ledger_query",
      "market_query",
      "life_tracker_query",
    ]);
    expect(writeTools).toEqual([
      "ledger_add_transaction",
      "moment_publish",
      "post_save_draft",
      "bookmark_add",
      "life_tracker_update",
      "send_feishu_notification",
    ]);
  });

  it("enforces two-phase Prepare -> Confirm gate for ledger_add_transaction (in CNY yuan) and blocks tampering/replay", async () => {
    // Stage 1: Prepare must NOT write to DB
    const prepareRes = await executeServerTool(
      {
        mode: "call",
        name: "ledger_add_transaction",
        input: {
          type: "expense",
          amount: 36.5,
          account: "微信",
          category: "餐饮",
          merchant: "瑞幸咖啡",
          note: "生椰拿铁",
          occurredAt: "2026-11-26",
        },
      },
      adminActor,
      db,
    );

    expect(prepareRes.ok).toBe(true);
    expect(prepareRes.status).toBe("pending_confirm");
    if (prepareRes.status !== "pending_confirm") throw new Error("expected pending_confirm");
    expect(prepareRes.proposal.title).toContain("支出");
    expect(prepareRes.proposal.summary).toContain("¥36.50");
    expect(prepareRes.proposal.proposalToken).toContain(".");

    // Verify 0 transactions written before confirmation
    const beforeQuery = await executeServerTool(
      { name: "ledger_query", input: { month: "2026-11" } },
      adminActor,
      db,
    );
    expect(beforeQuery.ok).toBe(true);
    expect(beforeQuery.content).toContain("共 0 笔");

    // Tampered token or mismatched admin must fail
    const wrongAdminRes = await confirmServerTool(
      prepareRes.proposal.proposalToken,
      { id: 999, username: "other" },
      db,
    );
    expect(wrongAdminRes.ok).toBe(false);

    const tamperedRes = await confirmServerTool(
      `${prepareRes.proposal.proposalToken}tampered`,
      adminActor,
      db,
    );
    expect(tamperedRes.ok).toBe(false);

    const expiredToken = signProposalToken({
      adminId: adminActor.id,
      tool: "ledger_add_transaction",
      resolvedArgs: { kind: "expense", amount: 10 },
      exp: Date.now() - 1000,
    });
    const expiredRes = await confirmServerTool(expiredToken, adminActor, db);
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.content).toContain("有效期");

    // Stage 2: Valid confirmation commits transaction in yuan
    const confirmRes = await confirmServerTool(
      prepareRes.proposal.proposalToken,
      adminActor,
      db,
    );
    expect(confirmRes.ok).toBe(true);
    expect(confirmRes.status).toBe("confirmed");
    expect(confirmRes.content).toContain("¥36.50");
    expect(confirmRes.content).toContain("微信");
    expect(confirmRes.content).toContain("餐饮");

    // Duplicate replay of same token must be rejected to prevent double-charging
    const replayRes = await confirmServerTool(
      prepareRes.proposal.proposalToken,
      adminActor,
      db,
    );
    expect(replayRes.ok).toBe(false);

    // Read tool reflects the newly committed transaction
    const afterQuery = await executeServerTool(
      { name: "ledger_query", input: { month: "2026-11" } },
      adminActor,
      db,
    );
    expect(afterQuery.ok).toBe(true);
    expect(afterQuery.content).toContain("¥36.50");
    expect(afterQuery.content).toContain("瑞幸咖啡");
  });

  it("prepares and confirms post_save_draft, moment_publish, bookmark_add, life_tracker_update, and reads via site_search / site_overview", async () => {
    // 1. Save a blog draft via Prepare -> Confirm
    const postPrep = await executeServerTool(
      {
        name: "post_save_draft",
        input: {
          title: "Turso 与全站 AI 助理架构手记",
          slug: "turso-ai-architecture",
          description: "全站 46 表数据打通实践",
          content: "# 核心设计\n\n采用两阶段 HMAC 确认门控保障安全。",
          tags: ["AI", "Turso"],
        },
      },
      adminActor,
      db,
    );
    expect(postPrep.status).toBe("pending_confirm");
    if (postPrep.status !== "pending_confirm") throw new Error("expected pending_confirm");

    const postConfirmed = await confirmServerTool(
      postPrep.proposal.proposalToken,
      adminActor,
      db,
    );
    expect(postConfirmed.status).toBe("confirmed");

    // 2. Read full Markdown content by postSlug via site_search
    const postRead = await executeServerTool(
      { name: "site_search", input: { postSlug: "turso-ai-architecture" } },
      adminActor,
      db,
    );
    expect(postRead.ok).toBe(true);
    expect(postRead.content).toContain("采用两阶段 HMAC 确认门控保障安全");

    // 3. Publish moment via Prepare -> Confirm
    const momentPrep = await executeServerTool(
      { name: "moment_publish", input: { content: "今天把全站 AI 工具总线跑通了！", mood: "愉快" } },
      adminActor,
      db,
    );
    if (momentPrep.status !== "pending_confirm") throw new Error("expected pending_confirm");
    const momentConfirmed = await confirmServerTool(
      momentPrep.proposal.proposalToken,
      adminActor,
      db,
    );
    expect(momentConfirmed.status).toBe("confirmed");

    // 4. Add bookmark via Prepare -> Confirm
    const bmPrep = await executeServerTool(
      {
        name: "bookmark_add",
        input: {
          title: "Drizzle ORM Docs",
          url: "https://orm.drizzle.team",
          kind: "link",
          summary: "TypeScript SQLite & Turso ORM",
          tags: ["db"],
          isPublic: true,
        },
      },
      adminActor,
      db,
    );
    if (bmPrep.status !== "pending_confirm") throw new Error("expected pending_confirm");
    const bmConfirmed = await confirmServerTool(bmPrep.proposal.proposalToken, adminActor, db);
    expect(bmConfirmed.status).toBe("confirmed");

    // 5. Update bookshelf & games via life_tracker_update
    const bookPrep = await executeServerTool(
      {
        name: "life_tracker_update",
        input: {
          domain: "library",
          title: "设计数据密集型应用",
          author: "Martin Kleppmann",
          status: "reading",
          progress: "68%",
          rating: 5,
          note: "分布式共识与复制必读",
        },
      },
      adminActor,
      db,
    );
    if (bookPrep.status !== "pending_confirm") throw new Error("expected pending_confirm");
    const bookConfirmed = await confirmServerTool(bookPrep.proposal.proposalToken, adminActor, db);
    expect(bookConfirmed.status).toBe("confirmed");

    // 6. Verify site_overview, site_search (keyword), and life_tracker_query
    const overview = await executeServerTool(
      { name: "site_overview", input: { liveQuotes: false } },
      adminActor,
      db,
    );
    expect(overview.ok).toBe(true);
    expect(overview.content).toContain("草稿 1 篇");
    expect(overview.content).toContain("说说动态：1 条");
    expect(overview.content).toContain("《设计数据密集型应用》(68%)");

    const crossSearch = await executeServerTool(
      { name: "site_search", input: { query: "Drizzle" } },
      adminActor,
      db,
    );
    expect(crossSearch.ok).toBe(true);
    expect(crossSearch.content).toContain("Drizzle ORM Docs");

    const libQuery = await executeServerTool(
      { name: "life_tracker_query", input: { domain: "library" } },
      adminActor,
      db,
    );
    expect(libQuery.ok).toBe(true);
    expect(libQuery.content).toContain("设计数据密集型应用");
    expect(libQuery.content).toContain("68%");
  });
});

describe("assistant cloud roaming LWW sync", () => {
  it("merges conversations, memories, tasks, notes, skills with LWW and soft-delete tombstones", async () => {
    const initial = await getCloudState(db);
    expect(initial.conversations).toEqual([]);
    expect(initial.memories).toEqual([]);

    // 1. Push initial items
    const firstSync = await syncCloudState(
      {
        conversations: [
          {
            id: "conv_1",
            title: "首条漫游对话",
            createdAt: 1000,
            updatedAt: 2000,
            titled: true,
            messages: [{ id: "m1", role: "user", createdAt: 1000, blocks: [], text: "你好" }],
          },
        ],
        memories: [
          {
            id: "mem_1",
            text: "用户喜欢浅色磨砂玻璃主题",
            tags: ["偏好"],
            source: "user",
            hits: 2,
            createdAt: 1000,
            updatedAt: 2000,
          },
        ],
        tasks: [
          {
            id: "task_1",
            title: "每周复盘账本",
            status: "todo",
            notes: "检查餐饮预算",
            dueAt: 5000,
            createdAt: 1000,
            updatedAt: 2000,
          },
        ],
        notes: [
          {
            id: "note_1",
            title: "灵感",
            text: "把 Copilot 抽屉接到全站工具总线上",
            createdAt: 1000,
            updatedAt: 2000,
          },
        ],
        skills: [
          {
            id: "skill_custom_1",
            name: "月度财务审计",
            emoji: "💰",
            when: "用户要求做月度复盘时",
            steps: "先查 ledger_query 再给节省建议",
            enabled: true,
            createdAt: 1000,
            updatedAt: 2000,
          },
        ],
      },
      db,
    );

    expect(firstSync.ok).toBe(true);
    expect(firstSync.conversations).toHaveLength(1);
    expect(firstSync.conversations[0].summary).toBe("你好");
    expect(firstSync.memories[0].tags).toEqual(["偏好"]);
    expect(firstSync.tasks[0].notes).toBe("检查餐饮预算");
    expect(firstSync.notes[0].title).toBe("灵感");
    expect(firstSync.skills[0].name).toBe("月度财务审计");

    // 2. Stale update (updatedAt = 1500 < 2000) must NOT overwrite newer DB state
    const staleSync = await syncCloudState(
      {
        conversations: [
          {
            id: "conv_1",
            title: "旧设备过期标题",
            createdAt: 1000,
            updatedAt: 1500,
            messages: [],
          },
        ],
      },
      db,
    );
    expect(staleSync.conversations[0].title).toBe("首条漫游对话");

    // 3. Newer update (updatedAt = 3000 > 2000) overwrites cleanly
    const newerSync = await syncCloudState(
      {
        conversations: [
          {
            id: "conv_1",
            title: "新设备更新后的标题",
            createdAt: 1000,
            updatedAt: 3000,
            messages: [{ id: "m1", role: "user", createdAt: 1000, blocks: [], text: "你好世界" }],
          },
        ],
      },
      db,
    );
    expect(newerSync.conversations[0].title).toBe("新设备更新后的标题");

    // 4. Soft delete removes entity from getCloudState and blocks older resurrection
    const afterDelete = await syncCloudState(
      {
        deletedConversationIds: ["conv_1"],
        deletedMemoryIds: ["mem_1"],
      },
      db,
    );
    expect(afterDelete.conversations).toHaveLength(0);
    expect(afterDelete.memories).toHaveLength(0);

    const resurrectAttempt = await syncCloudState(
      {
        conversations: [
          {
            id: "conv_1",
            title: "试图复活旧会话",
            createdAt: 1000,
            updatedAt: 3000,
            messages: [],
          },
        ],
      },
      db,
    );
    expect(resurrectAttempt.conversations).toHaveLength(0);
  });
});
