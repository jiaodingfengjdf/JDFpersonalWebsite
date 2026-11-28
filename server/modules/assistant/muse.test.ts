import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseLedgerDate } from "@/lib/ledger-date";
import { runMigrations } from "@/server/db/migrate";
import { openDatabase, type DatabaseConnection } from "@/server/db/open";
import * as schema from "@/server/db/schema";
import { createLedgerService } from "@/server/modules/ledger";
import { DEFAULT_ASSISTANT_ADMIN_SETTINGS } from "./contracts";
import {
  createSentinelApproval,
  formatSoulPrompt,
  getSoul,
  handleMuseAdminAction,
  isWithinQuietHours,
  listApprovals,
  listTrajectories,
  rateTrajectory,
  recordTrajectory,
  resolveSentinelApproval,
  runMuseHeartbeat,
  runMuseReflection,
  saveAssistantAdminSettings,
  syncCloudState,
  updateSoul,
} from "./index";

let directory: string;
let connection: DatabaseConnection;
let db: BetterSQLite3Database<typeof schema>;

const adminActor = { id: 1, username: "admin" };

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kirameku-muse-test-"));
  connection = openDatabase(path.join(directory, "test.db"));
  runMigrations(connection);
  db = drizzle(connection, { schema });
});

afterEach(() => {
  connection?.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("Muse self-evolving agent kernel", () => {
  it("initializes singleton SOUL row (id=1), updates version, and formats prompt", async () => {
    const initial = await getSoul(db);
    expect(initial.version).toBe(1);
    expect(initial.quietHours).toBe("23:00-07:30");
    expect(initial.briefingHour).toBe(8);
    expect(initial.principles.length).toBeGreaterThan(0);

    const updated = await updateSoul(
      {
        identity: "站长专属投研与生活管家 Muse",
        quietHours: "23:30-07:00",
        briefingHour: 9,
        learnedTraits: ["偏好先给量化结论", "关注纳指与港股互联网估值", "偏好先给量化结论"],
      },
      db,
    );
    expect(updated.version).toBe(2);
    expect(updated.quietHours).toBe("23:30-07:00");
    expect(updated.briefingHour).toBe(9);
    expect(updated.learnedTraits).toEqual([
      "偏好先给量化结论",
      "关注纳指与港股互联网估值",
    ]);

    const prompt = formatSoulPrompt(updated);
    expect(prompt).toContain("Muse 动态身份内核 (SOUL)");
    expect(prompt).toContain("站长专属投研与生活管家 Muse");
    expect(prompt).toContain("关注纳指与港股互联网估值");
  });

  it("records trajectories and rates by trajectory id or fallback conversationId", async () => {
    const t1 = await recordTrajectory(
      {
        id: "traj_001",
        conversationId: "conv_alpha",
        userPrompt: "帮我查一下本月餐饮预算",
        tools: ["ledger_query"],
        assistantExcerpt: "本月餐饮已支出 ¥880.00",
      },
      db,
    );
    expect(t1.id).toBe("traj_001");
    expect(t1.tools).toEqual(["ledger_query"]);
    expect(t1.feedback).toBe(0);

    const ratedDirect = await rateTrajectory("traj_001", 1, db);
    expect(ratedDirect?.feedback).toBe(1);

    // Non-existent id falls back to latest trajectory in conversationId
    const ratedByConv = await rateTrajectory("non_existent_msg_id", -1, db, "conv_alpha");
    expect(ratedByConv?.id).toBe("traj_001");
    expect(ratedByConv?.feedback).toBe(-1);

    const list = await listTrajectories(10, db);
    expect(list).toHaveLength(1);
    expect(list[0].feedback).toBe(-1);
  });

  it("skips reflection with zero LLM calls when no unreflected trajectories exist, and evolves lessons/traits/candidate skills when trajectories exist", async () => {
    const mockFetch = vi.fn();

    // 0 unreflected trajectories -> zero token cost
    const emptyRes = await runMuseReflection({ fetchImpl: mockFetch as unknown as typeof fetch }, db);
    expect(emptyRes).toEqual({
      ok: true,
      processed: 0,
      lessonsAdded: 0,
      candidateSkillsAdded: 0,
      soulUpdated: false,
    });
    expect(mockFetch).not.toHaveBeenCalled();

    // Configure runtime API key so LLM reflection path is exercised
    await saveAssistantAdminSettings(
      {
        ...DEFAULT_ASSISTANT_ADMIN_SETTINGS,
        team: ["chief", "researcher", "writer", "coach"],
        apiKey: "sk-test-deepseek-key-123456",
        clearApiKey: false,
        clearImageApiKey: false,
      },
      db,
    );

    await recordTrajectory(
      {
        id: "traj_neg",
        conversationId: "conv_1",
        userPrompt: "复盘本周持仓与账本现金流",
        tools: ["market_query", "ledger_query"],
        assistantExcerpt: "回答过于笼统",
      },
      db,
    );
    await rateTrajectory("traj_neg", -1, db);

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                strategicLessons: [
                  "涉及持仓与现金流复盘时，必须同时列出具体涨跌幅与当月结余金额",
                ],
                learnedTraits: ["站长每周日固定复盘持仓与现金流"],
                candidateSkills: [
                  {
                    name: "持仓与现金流联合复盘",
                    when: "当站长要求联合分析投资组合与月度账本时",
                    steps: "1. 调用 market_query 拉取持仓快照；2. 调用 ledger_query 拉取当月结余；3. 给出仓位与安全垫结论。",
                  },
                ],
                trajectoryLessons: [
                  {
                    id: "traj_neg",
                    lesson: "未给出精确现金流数字导致负反馈，下次需量化对比。",
                  },
                ],
              }),
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const reflectRes = await runMuseReflection(
      { fetchImpl: mockFetch as unknown as typeof fetch },
      db,
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(reflectRes.ok).toBe(true);
    expect(reflectRes.processed).toBe(1);
    expect(reflectRes.lessonsAdded).toBe(1);
    expect(reflectRes.candidateSkillsAdded).toBe(1);
    expect(reflectRes.soulUpdated).toBe(true);

    // Verify trajectory marked reflected + lesson stored
    const trajectories = await listTrajectories(10, db);
    expect(trajectories[0].reflected).toBe(true);
    expect(trajectories[0].lesson).toContain("量化对比");

    // Verify dashboard via handleMuseAdminAction GET & candidate skill approval
    const dashboard = (await handleMuseAdminAction("GET", {}, adminActor, db)) as {
      soul: { version: number; learnedTraits: string[] };
      candidateSkills: Array<{ id: string; name: string; emoji: string; enabled: boolean }>;
      strategicMemories: Array<{ id: string; text: string; tags: string[] }>;
    };
    expect(dashboard.soul.learnedTraits).toContain("站长每周日固定复盘持仓与现金流");
    expect(dashboard.strategicMemories).toHaveLength(1);
    expect(dashboard.strategicMemories[0].tags).toEqual(["策略经验", "Muse反思"]);
    expect(dashboard.candidateSkills).toHaveLength(1);
    expect(dashboard.candidateSkills[0].emoji).toBe("🧬");
    expect(dashboard.candidateSkills[0].enabled).toBe(false);

    // Approve candidate skill -> enabled becomes true, leaves candidateSkills list
    const candId = dashboard.candidateSkills[0].id;
    const approveRes = (await handleMuseAdminAction(
      "POST",
      { action: "approve_skill", id: candId },
      adminActor,
      db,
    )) as { ok: boolean; skill: { enabled: boolean } };
    expect(approveRes.ok).toBe(true);
    expect(approveRes.skill.enabled).toBe(true);

    const afterApprove = (await handleMuseAdminAction("GET", {}, adminActor, db)) as {
      candidateSkills: unknown[];
    };
    expect(afterApprove.candidateSkills).toHaveLength(0);
  });

  it("enforces L1 zero-token pre-filter (quiet hours & no triggers) and L2 briefing on due tasks / budget >= 85% / daily briefing", async () => {
    expect(isWithinQuietHours("23:00-07:30", 23, 15)).toBe(true);
    expect(isWithinQuietHours("23:00-07:30", 2, 0)).toBe(true);
    expect(isWithinQuietHours("23:00-07:30", 7, 30)).toBe(false);
    expect(isWithinQuietHours("23:00-07:30", 14, 0)).toBe(false);

    const mockFetch = vi.fn();

    // 1) Quiet hours (2026-11-28 01:00 UTC+8 = 2026-11-27T17:00:00Z)
    const quietRes = await runMuseHeartbeat(
      {
        force: false,
        now: new Date("2026-11-27T17:00:00.000Z"),
        fetchImpl: mockFetch as unknown as typeof fetch,
      },
      db,
    );
    expect(quietRes.skipped).toBe("quiet_hours");
    expect(mockFetch).not.toHaveBeenCalled();

    // 2) Daytime without triggers (2026-11-28 14:00 UTC+8 = 2026-11-28T06:00:00Z)
    const idleRes = await runMuseHeartbeat(
      {
        force: false,
        now: new Date("2026-11-28T06:00:00.000Z"),
        fetchImpl: mockFetch as unknown as typeof fetch,
      },
      db,
    );
    expect(idleRes.skipped).toBe("no_triggers");
    expect(mockFetch).not.toHaveBeenCalled();

    // 3) Seed due task + >=85% ledger budget + 08:10 UTC+8 briefing window (2026-11-28T00:10:00Z)
    const targetNow = new Date("2026-11-28T00:10:00.000Z");
    await syncCloudState(
      {
        tasks: [
          {
            id: "task_due_1",
            title: "提交季度投研总结",
            status: "todo",
            dueAt: targetNow.getTime() - 60_000,
            createdAt: targetNow.getTime() - 3600_000,
            updatedAt: targetNow.getTime() - 3600_000,
          },
        ],
      },
      db,
    );

    const ledger = createLedgerService(db);
    const acc = await ledger.createAccount({
      name: "招行卡",
      kind: "bank",
      initial_balance: 5000,
      currency: "CNY",
      sort: 1,
    });
    const cat = await ledger.createCategory({
      name: "数码装备",
      kind: "expense",
      icon: "💻",
      sort: 1,
    });
    await ledger.upsertBudget({
      category_id: cat.id,
      month: "2026-11",
      amount: 1000,
    });
    await ledger.createTransaction({
      account_id: acc.id,
      category_id: cat.id,
      kind: "expense",
      amount: 900, // 90% >= 85%
      occurred_at: parseLedgerDate("2026-11-20"),
      merchant: "Apple Store",
      note: "配件",
      tags: [],
    });

    const activeRes = await runMuseHeartbeat(
      {
        force: false,
        now: targetNow,
      },
      db,
    );
    expect(activeRes.skipped).toBeUndefined();
    const triggerKinds = activeRes.triggers.map((t) => t.kind);
    expect(triggerKinds).toContain("due_tasks");
    expect(triggerKinds).toContain("budget_warning");
    expect(triggerKinds).toContain("daily_briefing");
    expect(activeRes.title).toContain("Muse 早安简报 · 2026-11-28");
    expect(activeRes.body).toContain("提交季度投研总结");
    expect(activeRes.body).toContain("数码装备");

    // Verify daily_briefing deduplication on the same day
    await db
      .update(schema.assistantTask)
      .set({ status: "done" })
      .where(eq(schema.assistantTask.id, "task_due_1"));
    await ledger.upsertBudget({
      category_id: cat.id,
      month: "2026-11",
      amount: 5000, // now 900 / 5000 = 18% < 85%
    });

    const secondMorningRes = await runMuseHeartbeat(
      {
        force: false,
        now: new Date("2026-11-28T00:25:00.000Z"),
      },
      db,
    );
    expect(secondMorningRes.skipped).toBe("no_triggers");
  });

  it("manages one-time Sentinel external approvals with SHA-256 token verification and replay block", async () => {
    const created = await createSentinelApproval(
      {
        tool: "post_save_draft",
        title: "保存文章草稿",
        summary: "《Phase 2 自进化笔记》",
        args: { slug: "phase2-muse" },
      },
      db,
    );
    expect(created.rawToken.length).toBeGreaterThan(20);
    expect(created.approveUrl).toContain("/api/internal/approve?");
    expect(created.approveUrl).toContain("decision=approved");

    // Ensure tokenHash in DB is NOT equal to rawToken
    const [rawRow] = await db
      .select()
      .from(schema.agentApproval)
      .where(eq(schema.agentApproval.id, created.approval.id));
    expect(rawRow.tokenHash).not.toBe(created.rawToken);
    expect(rawRow.tokenHash).toHaveLength(64);

    // Wrong token fails
    const badTokenRes = await resolveSentinelApproval(
      {
        id: created.approval.id,
        token: "wrong-token",
        decision: "approved",
      },
      db,
    );
    expect(badTokenRes.ok).toBe(false);
    expect(badTokenRes.status).toBe("invalid_token");

    // Valid token succeeds once
    const okRes = await resolveSentinelApproval(
      {
        id: created.approval.id,
        token: created.rawToken,
        decision: "approved",
      },
      db,
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe("approved");

    // Replay with same valid token is blocked
    const replayRes = await resolveSentinelApproval(
      {
        id: created.approval.id,
        token: created.rawToken,
        decision: "rejected",
      },
      db,
    );
    expect(replayRes.ok).toBe(false);
    expect(replayRes.status).toBe("already_resolved");

    const listed = await listApprovals(10, db);
    expect(listed).toHaveLength(1);
    expect(listed[0].status).toBe("approved");
  });
});
