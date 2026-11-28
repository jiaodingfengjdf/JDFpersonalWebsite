import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockLoadRuntime = vi.fn();
const mockGetAdminSession = vi.fn();
const mockListServerToolSchemas = vi.fn();
const mockExecuteServerTool = vi.fn();
const mockConfirmServerTool = vi.fn();
const mockGetCloudState = vi.fn();
const mockSyncCloudState = vi.fn();
const mockHandleMuseProxy = vi.fn();
const mockHandleMemosAdmin = vi.fn();
const mockHandleReportsAdmin = vi.fn();

vi.mock("@/server/modules/assistant", () => ({
  loadAssistantRuntimeConfig: (...args: unknown[]) => mockLoadRuntime(...args),
  listServerToolSchemas: (...args: unknown[]) => mockListServerToolSchemas(...args),
  executeServerTool: (...args: unknown[]) => mockExecuteServerTool(...args),
  confirmServerTool: (...args: unknown[]) => mockConfirmServerTool(...args),
  getCloudState: (...args: unknown[]) => mockGetCloudState(...args),
  syncCloudState: (...args: unknown[]) => mockSyncCloudState(...args),
  handleMuseProxyRequest: (...args: unknown[]) => mockHandleMuseProxy(...args),
}));

vi.mock("@/server/modules/market/memos", () => ({
  handleMemosAdminAction: (...args: unknown[]) => mockHandleMemosAdmin(...args),
}));

vi.mock("@/server/modules/reports", () => ({
  handleReportsAdminAction: (...args: unknown[]) => mockHandleReportsAdmin(...args),
}));

vi.mock("@/server/auth/guard", () => ({
  getAdminSession: (...args: unknown[]) => mockGetAdminSession(...args),
}));

import { GET, POST } from "./route";

describe("/api/assistant/proxy/[...path]", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockLoadRuntime.mockReset();
    mockGetAdminSession.mockReset();
    mockListServerToolSchemas.mockReset();
    mockExecuteServerTool.mockReset();
    mockConfirmServerTool.mockReset();
    mockGetCloudState.mockReset();
    mockSyncCloudState.mockReset();
    mockGetAdminSession.mockResolvedValue({ id: 1, username: "admin" });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("rejects cross-origin or missing-origin requests with 403", async () => {
    const crossReq = new NextRequest("http://localhost:3000/api/assistant/proxy/messages", {
      method: "POST",
      headers: {
        origin: "https://evil.example.com",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "deepseek-flash", messages: [] }),
    });
    const crossRes = await POST(crossReq, { params: Promise.resolve({ path: ["messages"] }) });
    expect(crossRes.status).toBe(403);

    const noOriginReq = new NextRequest("http://localhost:3000/api/assistant/proxy/messages", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "deepseek-flash", messages: [] }),
    });
    const noOriginRes = await POST(noOriginReq, { params: Promise.resolve({ path: ["messages"] }) });
    expect(noOriginRes.status).toBe(403);
  });

  it("rejects anonymous non-admin callers with 401 across messages, tools, and sync", async () => {
    mockGetAdminSession.mockResolvedValue(null);

    const req = new NextRequest("http://localhost:3000/api/assistant/proxy/messages", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "deepseek-flash", messages: [] }),
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["messages"] }) });
    expect(res.status).toBe(401);
    const data = await res.json();
    expect(data.error?.code).toBe("unauthorized");

    const syncGetReq = new NextRequest("http://localhost:3000/api/assistant/proxy/sync");
    const syncGetRes = await GET(syncGetReq, { params: Promise.resolve({ path: ["sync"] }) });
    expect(syncGetRes.status).toBe(401);
  });

  it("returns 400 when DeepSeek API key is not configured on server", async () => {
    mockLoadRuntime.mockResolvedValue({
      baseUrl: "https://api.deepseek.com",
      apiKey: "",
      imageBaseUrl: "https://grsai.dakka.com.cn",
      imageApiKey: "",
      model: "deepseek-flash",
      systemPrompt: "",
      mockMode: false,
    });

    const req = new NextRequest("http://localhost:3000/api/assistant/proxy/messages", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "deepseek-flash", messages: [] }),
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["messages"] }) });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error?.code).toBe("no_api_key");
  });

  it("forwards messages with server-decrypted x-api-key for authenticated admin", async () => {
    mockLoadRuntime.mockResolvedValue({
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-secret-deepseek-9999",
      imageBaseUrl: "https://grsai.dakka.com.cn",
      imageApiKey: "sk-secret-image-8888",
      model: "deepseek-flash",
      systemPrompt: "",
      mockMode: false,
    });

    const upstreamSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "msg_1", content: [{ type: "text", text: "ok" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = upstreamSpy as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/assistant/proxy/messages", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "deepseek-flash", messages: [], stream: false }),
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["messages"] }) });
    expect(res.status).toBe(200);
    expect(upstreamSpy).toHaveBeenCalledTimes(1);

    const [url, init] = upstreamSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/anthropic/v1/messages");
    const hdrs = new Headers(init.headers);
    expect(hdrs.get("x-api-key")).toBe("sk-secret-deepseek-9999");

    const bodyText = await res.text();
    expect(bodyText).not.toContain("sk-secret-deepseek-9999");
  });

  it("forwards image generation with server-decrypted imageApiKey", async () => {
    mockLoadRuntime.mockResolvedValue({
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-secret-deepseek-9999",
      imageBaseUrl: "https://grsai.dakka.com.cn",
      imageApiKey: "sk-secret-image-8888",
      model: "deepseek-flash",
      systemPrompt: "",
      mockMode: false,
    });

    const upstreamSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "img_1", status: "succeeded", results: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = upstreamSpy as unknown as typeof fetch;

    const req = new NextRequest("http://localhost:3000/api/assistant/proxy/image", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "gpt-image-2.6", prompt: "a blue sky" }),
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["image"] }) });
    expect(res.status).toBe(200);
    const [url, init] = upstreamSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://grsai.dakka.com.cn/v1/api/generate");
    const hdrs = new Headers(init.headers);
    expect(hdrs.get("authorization")).toBe("Bearer sk-secret-image-8888");
  });

  it("serves GET/POST /api/assistant/proxy/tools for schema listing, tool execution, and two-phase confirm", async () => {
    mockListServerToolSchemas.mockReturnValue([
      { name: "site_overview", description: "overview", input_schema: { type: "object", properties: {} }, write: false },
    ]);

    const getReq = new NextRequest("http://localhost:3000/api/assistant/proxy/tools");
    const getRes = await GET(getReq, { params: Promise.resolve({ path: ["tools"] }) });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      tools: [
        { name: "site_overview", description: "overview", input_schema: { type: "object", properties: {} }, write: false },
      ],
    });

    mockExecuteServerTool.mockResolvedValue({
      ok: true,
      status: "pending_confirm",
      content: "待确认",
      proposal: {
        proposalToken: "tok_123",
        tool: "moment_publish",
        title: "发布说说",
        summary: "测试说说",
        fields: [],
      },
    });

    const callReq = new NextRequest("http://localhost:3000/api/assistant/proxy/tools", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "moment_publish", input: { content: "测试说说" } }),
    });
    const callRes = await POST(callReq, { params: Promise.resolve({ path: ["tools"] }) });
    expect(callRes.status).toBe(200);
    expect(mockExecuteServerTool).toHaveBeenCalledWith(
      { mode: "call", name: "moment_publish", input: { content: "测试说说" } },
      { id: 1, username: "admin" },
    );

    mockConfirmServerTool.mockResolvedValue({
      ok: true,
      status: "confirmed",
      content: "已成功执行：说说已发布",
    });

    const confirmReq = new NextRequest("http://localhost:3000/api/assistant/proxy/tools", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mode: "confirm", proposalToken: "tok_123" }),
    });
    const confirmRes = await POST(confirmReq, { params: Promise.resolve({ path: ["tools"] }) });
    expect(confirmRes.status).toBe(200);
    expect(mockConfirmServerTool).toHaveBeenCalledWith("tok_123", { id: 1, username: "admin" });
  });

  it("serves GET/POST /api/assistant/proxy/sync for admin cloud roaming", async () => {
    mockGetCloudState.mockResolvedValue({
      conversations: [],
      memories: [],
      tasks: [],
      notes: [],
      skills: [],
      syncedAt: 1700000000000,
    });

    const getReq = new NextRequest("http://localhost:3000/api/assistant/proxy/sync");
    const getRes = await GET(getReq, { params: Promise.resolve({ path: ["sync"] }) });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({ syncedAt: 1700000000000 });

    mockSyncCloudState.mockResolvedValue({
      ok: true,
      conversations: [{ id: "c1", title: "同步测试" }],
      memories: [],
      tasks: [],
      notes: [],
      skills: [],
      syncedAt: 1700000000500,
    });

    const postReq = new NextRequest("http://localhost:3000/api/assistant/proxy/sync", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        conversations: [{ id: "c1", title: "同步测试", createdAt: 1, updatedAt: 2, messages: [] }],
      }),
    });
    const postRes = await POST(postReq, { params: Promise.resolve({ path: ["sync"] }) });
    expect(postRes.status).toBe(200);
    expect(mockSyncCloudState).toHaveBeenCalledTimes(1);
    expect(await postRes.json()).toMatchObject({ ok: true, syncedAt: 1700000000500 });
  });

  it("forwards PDF file uploads to DeepSeek /files with the server key", async () => {
    mockLoadRuntime.mockResolvedValue({
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-test-server-key",
      imageBaseUrl: "https://grsai.dakka.com.cn",
      imageApiKey: "sk-secret-image-8888",
      model: "deepseek-flash",
      systemPrompt: "",
      mockMode: false,
    });

    const upstreamSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ id: "file_abc", filename: "bill.pdf", bytes: 1234, purpose: "rich_layout_recognition" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    globalThis.fetch = upstreamSpy as unknown as typeof fetch;

    const form = new FormData();
    form.append("purpose", "rich_layout_recognition");
    form.append("file", new Blob(["%PDF-bill"], { type: "application/pdf" }), "bill.pdf");
    const req = new NextRequest("http://localhost:3000/api/assistant/proxy/files", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
      },
      body: form,
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["files"] }) });
    expect(res.status).toBe(200);
    expect(upstreamSpy).toHaveBeenCalledTimes(1);
    const [url, init] = upstreamSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/files");
    const hdrs = new Headers(init.headers);
    expect(hdrs.get("authorization")).toBe("Bearer sk-test-server-key");
    const data = (await res.json()) as { id?: string };
    expect(data.id).toBe("file_abc");
  });

  it("rejects anonymous file uploads with 401", async () => {
    mockGetAdminSession.mockResolvedValue(null);
    const form = new FormData();
    form.append("purpose", "rich_layout_recognition");
    form.append("file", new Blob(["%PDF-bill"], { type: "application/pdf" }), "bill.pdf");
    const req = new NextRequest("http://localhost:3000/api/assistant/proxy/files", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        host: "localhost:3000",
      },
      body: form,
    });
    const res = await POST(req, { params: Promise.resolve({ path: ["files"] }) });
    expect(res.status).toBe(401);
  });
});
