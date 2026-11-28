import { NextResponse } from "next/server";
import { getAdminSession } from "@/server/auth/guard";
import { assertSameOrigin } from "@/server/http/origin";
import {
  confirmServerTool,
  executeServerTool,
  getCloudState,
  handleMuseProxyRequest,
  listServerToolSchemas,
  loadAssistantRuntimeConfig,
  syncCloudState,
} from "@/server/modules/assistant";
import { handleMemosAdminAction } from "@/server/modules/market/memos";
import { handleReportsAdminAction } from "@/server/modules/reports";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "cache-control": "private, no-store" };

function normalizeApiRoot(baseUrl: string, fallback: string): string {
  let root = (baseUrl || "").trim();
  if (!root) return fallback;
  if (!/^https?:\/\//i.test(root)) root = `https://${root}`;
  for (let i = 0; i < 8; i += 1) {
    const before = root;
    root = root.replace(/\/+$/, "");
    if (/\/v1$/i.test(root)) {
      root = root.slice(0, -3);
      continue;
    }
    if (/\/anthropic$/i.test(root)) {
      root = root.slice(0, -"/anthropic".length);
      continue;
    }
    root = root.replace(/\/+$/, "");
    if (root === before) break;
  }
  return root || fallback;
}

function jsonError(status: number, message: string, code: string) {
  return NextResponse.json(
    { error: { message, code } },
    { status, headers: NO_STORE },
  );
}

function buildPassthroughResponse(upstream: Response): Response {
  const headers = new Headers();
  const contentType = upstream.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  headers.set("cache-control", "private, no-store");
  if (contentType?.includes("text/event-stream")) {
    headers.set("x-accel-buffering", "no");
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

async function handleProxy(
  request: Request,
  segments: string[],
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    if (!request.headers.get("origin")) {
      return jsonError(403, "跨站请求被拒绝", "forbidden");
    }
    try {
      assertSameOrigin(request);
    } catch {
      return jsonError(403, "跨站请求被拒绝", "forbidden");
    }
  }

  const admin = await getAdminSession();
  if (!admin) {
    return jsonError(401, "私人 AI 助理仅限站长本人登录使用", "unauthorized");
  }

  const action = segments[0] ?? "";
  const rest = segments.slice(1);

  if (action === "tools" && rest.length === 0) {
    if (request.method === "GET") {
      return NextResponse.json(
        { tools: listServerToolSchemas() },
        { status: 200, headers: NO_STORE },
      );
    }
    if (request.method === "POST") {
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = await request.json();
        body =
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
      } catch {
        return jsonError(400, "请求体不是合法 JSON", "bad_json");
      }

      if (body.mode === "confirm") {
        const proposalToken =
          typeof body.proposalToken === "string" ? body.proposalToken : "";
        const confirmed = await confirmServerTool(proposalToken, admin);
        return NextResponse.json(confirmed, { status: 200, headers: NO_STORE });
      }

      const name = typeof body.name === "string" ? body.name : "";
      const input =
        body.input && typeof body.input === "object" && !Array.isArray(body.input)
          ? (body.input as Record<string, unknown>)
          : {};
      const executed = await executeServerTool(
        { mode: "call", name, input },
        admin,
      );
      return NextResponse.json(executed, { status: 200, headers: NO_STORE });
    }
    return jsonError(405, "不支持的请求方法", "method_not_allowed");
  }

  if (action === "sync" && rest.length === 0) {
    if (request.method === "GET") {
      const state = await getCloudState();
      return NextResponse.json(state, { status: 200, headers: NO_STORE });
    }
    if (request.method === "POST") {
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = await request.json();
        body =
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
      } catch {
        return jsonError(400, "请求体不是合法 JSON", "bad_json");
      }
      const synced = await syncCloudState(body);
      return NextResponse.json(synced, { status: 200, headers: NO_STORE });
    }
    return jsonError(405, "不支持的请求方法", "method_not_allowed");
  }

  if (action === "muse" && rest.length === 0) {
    if (request.method === "GET" || request.method === "POST") {
      return handleMuseProxyRequest(request, admin);
    }
    return jsonError(405, "不支持的请求方法", "method_not_allowed");
  }

  if (action === "reports" && rest.length === 0) {
    if (request.method !== "POST") {
      return jsonError(405, "不支持的请求方法", "method_not_allowed");
    }
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await request.json();
      body =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
    } catch {
      return jsonError(400, "请求体不是合法 JSON", "bad_json");
    }
    const result = await handleReportsAdminAction(body);
    return NextResponse.json(result, { status: 200, headers: NO_STORE });
  }

  if (action === "memos" && rest.length === 0) {
    if (request.method !== "POST") {
      return jsonError(405, "不支持的请求方法", "method_not_allowed");
    }
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await request.json();
      body =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
    } catch {
      return jsonError(400, "请求体不是合法 JSON", "bad_json");
    }
    const result = await handleMemosAdminAction(body);
    return NextResponse.json(result, { status: 200, headers: NO_STORE });
  }

  const runtime = await loadAssistantRuntimeConfig();

  const deepseekRoot = normalizeApiRoot(
    runtime.baseUrl,
    "https://api.deepseek.com",
  );
  const imageRoot = (runtime.imageBaseUrl || "https://grsai.dakka.com.cn")
    .trim()
    .replace(/\/+$/, "");

  const incomingUrl = new URL(request.url);
  let targetUrl = "";
  const upstreamHeaders = new Headers();
  let upstreamBody: BodyInit | undefined;

  if (action === "messages" && request.method === "POST") {
    if (!runtime.apiKey) {
      return jsonError(400, "站长尚未在设置中配置 DeepSeek API Key", "no_api_key");
    }
    targetUrl = `${deepseekRoot}/anthropic/v1/messages`;
    upstreamHeaders.set("content-type", "application/json");
    upstreamHeaders.set("x-api-key", runtime.apiKey);
    upstreamHeaders.set("anthropic-version", "2023-06-01");
    upstreamHeaders.set("anthropic-beta", "files-api-2025-04-14");
    upstreamBody = await request.text();
  } else if (action === "tts" && request.method === "POST") {
    if (!runtime.apiKey) {
      return jsonError(400, "站长尚未在设置中配置 DeepSeek API Key", "no_api_key");
    }
    targetUrl = `${deepseekRoot}/v1/tools/tts`;
    upstreamHeaders.set("authorization", `Bearer ${runtime.apiKey}`);
    upstreamHeaders.set("content-type", "application/json");
    upstreamHeaders.set("accept", "audio/*, application/json");
    upstreamBody = await request.text();
  } else if (action === "asr" && request.method === "POST") {
    if (!runtime.apiKey) {
      return jsonError(400, "站长尚未在设置中配置 DeepSeek API Key", "no_api_key");
    }
    targetUrl = `${deepseekRoot}/v1/tools/asr`;
    upstreamHeaders.set("authorization", `Bearer ${runtime.apiKey}`);
    upstreamHeaders.set("accept", "application/json");
    const contentType = request.headers.get("content-type");
    if (contentType) upstreamHeaders.set("content-type", contentType);
    upstreamBody = await request.arrayBuffer();
  } else if (action === "search" && request.method === "POST") {
    if (!runtime.apiKey) {
      return jsonError(400, "站长尚未在设置中配置 DeepSeek API Key", "no_api_key");
    }
    targetUrl = `${deepseekRoot}/v1/tools/search`;
    upstreamHeaders.set("authorization", `Bearer ${runtime.apiKey}`);
    upstreamHeaders.set("content-type", "application/json");
    upstreamBody = await request.text();
  } else if (action === "fetch" && request.method === "POST") {
    if (!runtime.apiKey) {
      return jsonError(400, "站长尚未在设置中配置 DeepSeek API Key", "no_api_key");
    }
    targetUrl = `${deepseekRoot}/v1/tools/fetch`;
    upstreamHeaders.set("authorization", `Bearer ${runtime.apiKey}`);
    upstreamHeaders.set("content-type", "application/json");
    upstreamBody = await request.text();
  } else if (action === "files") {
    if (!runtime.apiKey) {
      return jsonError(400, "站长尚未在设置中配置 DeepSeek API Key", "no_api_key");
    }
    upstreamHeaders.set("authorization", `Bearer ${runtime.apiKey}`);
    upstreamHeaders.set("accept", "application/json");
    if (request.method === "POST" && rest.length === 0) {
      targetUrl = `${deepseekRoot}/files`;
      const contentType = request.headers.get("content-type");
      if (contentType) upstreamHeaders.set("content-type", contentType);
      upstreamBody = await request.arrayBuffer();
    } else if (request.method === "GET" && rest.length === 0) {
      targetUrl = `${deepseekRoot}/files${incomingUrl.search}`;
    } else if (request.method === "DELETE" && rest.length === 1 && rest[0]) {
      targetUrl = `${deepseekRoot}/files/${encodeURIComponent(rest[0])}`;
    } else {
      return jsonError(404, "不支持的文件操作", "not_found");
    }
  } else if (action === "image" && request.method === "POST") {
    if (!runtime.imageApiKey) {
      return jsonError(400, "站长尚未在设置中配置生图 API Key", "no_image_api_key");
    }
    targetUrl = `${imageRoot}/v1/api/generate`;
    upstreamHeaders.set("authorization", `Bearer ${runtime.imageApiKey}`);
    upstreamHeaders.set("content-type", "application/json");
    upstreamBody = await request.text();
  } else {
    return jsonError(404, "未知的助理代理端点", "not_found");
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: upstreamHeaders,
      body: upstreamBody,
      signal: request.signal,
    });
    return buildPassthroughResponse(upstream);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return jsonError(499, "请求已取消", "aborted");
    }
    return jsonError(
      502,
      `上游服务连接失败：${error instanceof Error ? error.message : "网络异常"}`,
      "upstream_network_error",
    );
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  return handleProxy(request, path);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  return handleProxy(request, path);
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  return handleProxy(request, path);
}
