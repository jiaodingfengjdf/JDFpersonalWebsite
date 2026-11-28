import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockRunDuePostSchedules = vi.fn();
const mockRunChecksNow = vi.fn();
const mockFeedRefresh = vi.fn();
const mockPodcastRefreshAll = vi.fn();
const mockNotify = vi.fn();
const mockEnsureMuseTables = vi.fn();
const mockRunMuseHeartbeat = vi.fn();
const mockRunMuseReflection = vi.fn();
const mockResolveSentinelApproval = vi.fn();

vi.mock("@/server/env", () => ({
  env: {
    NODE_ENV: "test",
    CRON_SECRET: "test-cron-secret-123",
  },
}));

vi.mock("@/server/db/client", () => ({
  isTursoConfigured: () => false,
  getLibsqlClient: vi.fn(),
}));

vi.mock("@/server/modules/posts", () => ({
  getPostsService: () => ({
    runDuePostSchedules: (...args: unknown[]) =>
      mockRunDuePostSchedules(...args),
  }),
}));

vi.mock("@/server/modules/notifications/scheduler", () => ({
  runChecksNow: (...args: unknown[]) => mockRunChecksNow(...args),
}));

vi.mock("@/server/modules/feed", () => ({
  getFeedService: () => ({
    refresh: (...args: unknown[]) => mockFeedRefresh(...args),
  }),
}));

vi.mock("@/server/modules/podcast", () => ({
  getPodcastService: () => ({
    refreshAll: (...args: unknown[]) => mockPodcastRefreshAll(...args),
  }),
}));

vi.mock("@/server/modules/notifications", () => ({
  getNotificationsService: () => ({
    notify: (...args: unknown[]) => mockNotify(...args),
  }),
}));

vi.mock("@/server/modules/assistant/muse", () => ({
  ensureMuseTables: (...args: unknown[]) => mockEnsureMuseTables(...args),
  runMuseHeartbeat: (...args: unknown[]) => mockRunMuseHeartbeat(...args),
  runMuseReflection: (...args: unknown[]) => mockRunMuseReflection(...args),
  resolveSentinelApproval: (...args: unknown[]) =>
    mockResolveSentinelApproval(...args),
}));

import { GET, POST } from "./route";

describe("/api/internal/[action]", () => {
  beforeEach(() => {
    mockRunDuePostSchedules.mockReset().mockResolvedValue(1);
    mockRunChecksNow.mockReset().mockResolvedValue({
      ran_at: "2026-11-27T00:00:00.000Z",
      outcomes: [],
      triggered: ["market.alert"],
      errors: [],
    });
    mockFeedRefresh
      .mockReset()
      .mockResolvedValue({ fetched: 5, inserted: 2, failed: 0 });
    mockPodcastRefreshAll
      .mockReset()
      .mockResolvedValue({ shows: 1, inserted: 1 });
    mockNotify.mockReset().mockResolvedValue({ sent: true, outcomes: [] });
    mockEnsureMuseTables.mockReset().mockResolvedValue(undefined);
    mockRunMuseHeartbeat
      .mockReset()
      .mockResolvedValue({ ok: true, skipped: "no_triggers", triggers: [] });
    mockRunMuseReflection.mockReset().mockResolvedValue({
      ok: true,
      processed: 2,
      lessonsAdded: 1,
      candidateSkillsAdded: 0,
      soulUpdated: false,
    });
    mockResolveSentinelApproval.mockReset().mockResolvedValue({
      ok: true,
      status: "approved",
      message: "已批准操作「保存文章草稿」",
      approval: {
        id: "appr_1",
        tool: "post_save_draft",
        title: "保存文章草稿",
        summary: "《测试草稿》",
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects unauthorized cron requests with 401", async () => {
    const req = new Request("http://localhost:3000/api/internal/cron", {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
    });
    const res = await POST(req, { params: Promise.resolve({ action: "cron" }) });
    expect(res.status).toBe(401);
  });

  it("executes scheduled post, alert checks, feed refresh, and Muse heartbeat on valid secret", async () => {
    vi.useFakeTimers();
    // 2026-11-28 10:05 UTC+8 -> outside 00:00~00:14 reflection window
    vi.setSystemTime(new Date("2026-11-28T02:05:00.000Z"));

    const req = new Request(
      "http://localhost:3000/api/internal/cron?feeds=1",
      {
        method: "GET",
        headers: { "x-cron-secret": "test-cron-secret-123" },
      },
    );
    const res = await GET(req, { params: Promise.resolve({ action: "cron" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.posts_changed).toBe(1);
    expect(body.triggered).toEqual(["market.alert"]);
    expect(body.feeds_refreshed).toBe(true);
    expect(mockFeedRefresh).toHaveBeenCalledTimes(1);
    expect(mockPodcastRefreshAll).toHaveBeenCalledTimes(1);
    expect(mockRunMuseHeartbeat).toHaveBeenCalledWith({ force: false });
    expect(mockRunMuseReflection).not.toHaveBeenCalled();
  });

  it("triggers凌晨 runMuseReflection during 00:00~00:14 UTC+8 in cron tick", async () => {
    vi.useFakeTimers();
    // 2026-11-27T16:08:00.000Z === 2026-11-28 00:08:00 UTC+8
    vi.setSystemTime(new Date("2026-11-27T16:08:00.000Z"));

    const req = new Request("http://localhost:3000/api/internal/cron", {
      method: "POST",
      headers: { "x-cron-secret": "test-cron-secret-123" },
    });
    const res = await POST(req, { params: Promise.resolve({ action: "cron" }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mockRunMuseHeartbeat).toHaveBeenCalledTimes(1);
    expect(mockRunMuseReflection).toHaveBeenCalledTimes(1);
    expect(body.muse_reflection?.processed).toBe(2);
  });

  it("preserves POST /api/internal/notify behaviour", async () => {
    const req = new Request("http://localhost:3000/api/internal/notify", {
      method: "POST",
      headers: {
        authorization: "Bearer test-cron-secret-123",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        eventKey: "custom.probe",
        level: "info",
        title: "探针正常",
        body: "测试内容",
      }),
    });
    const res = await POST(req, {
      params: Promise.resolve({ action: "notify" }),
    });
    expect(res.status).toBe(200);
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it("handles /api/internal/heartbeat and /api/internal/reflect with CRON_SECRET", async () => {
    const unauthHeartbeat = new Request(
      "http://localhost:3000/api/internal/heartbeat",
      { method: "GET" },
    );
    const res401 = await GET(unauthHeartbeat, {
      params: Promise.resolve({ action: "heartbeat" }),
    });
    expect(res401.status).toBe(401);

    const forceHeartbeat = new Request(
      "http://localhost:3000/api/internal/heartbeat?force=1",
      {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-123" },
      },
    );
    const hbRes = await POST(forceHeartbeat, {
      params: Promise.resolve({ action: "heartbeat" }),
    });
    expect(hbRes.status).toBe(200);
    expect(mockRunMuseHeartbeat).toHaveBeenCalledWith({ force: true });

    const reflectReq = new Request(
      "http://localhost:3000/api/internal/reflect",
      {
        method: "POST",
        headers: { "x-cron-secret": "test-cron-secret-123" },
      },
    );
    const refRes = await POST(reflectReq, {
      params: Promise.resolve({ action: "reflect" }),
    });
    expect(refRes.status).toBe(200);
    expect(mockRunMuseReflection).toHaveBeenCalledTimes(1);
  });

  it("serves GET /api/internal/approve HTML result page without CRON_SECRET using one-time token", async () => {
    const validReq = new Request(
      "http://localhost:3000/api/internal/approve?id=appr_1&token=tok_abc&decision=approved",
      { method: "GET" },
    );
    const validRes = await GET(validReq, {
      params: Promise.resolve({ action: "approve" }),
    });
    expect(validRes.status).toBe(200);
    expect(validRes.headers.get("content-type")).toContain("text/html");
    const html = await validRes.text();
    expect(html).toContain("已批准执行");
    expect(html).toContain("保存文章草稿");
    expect(mockResolveSentinelApproval).toHaveBeenCalledWith({
      id: "appr_1",
      token: "tok_abc",
      decision: "approved",
    });

    const badDecisionReq = new Request(
      "http://localhost:3000/api/internal/approve?id=appr_1&token=tok_abc&decision=hack",
      { method: "GET" },
    );
    const badRes = await GET(badDecisionReq, {
      params: Promise.resolve({ action: "approve" }),
    });
    expect(badRes.status).toBe(400);
    const badHtml = await badRes.text();
    expect(badHtml).toContain("审批请求参数无效");
  });
});
