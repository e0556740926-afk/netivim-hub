import { NextRequest } from "next/server";
import { signSession, SESSION_COOKIE, SessionUser } from "@/lib/session";
import { userFromAccessToken, baseUrl, CORS } from "@/lib/mcp/oauth";
import { TOOLS, TOOL_MAP, ToolCtx, ToolError } from "@/lib/mcp/tools";

/**
 * MCP server for נתיבים שטח — Streamable HTTP transport, stateless
 * (no Mcp-Session-Id; every POST carries its own Bearer token).
 * Public in middleware: authentication is the OAuth Bearer token, checked here.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 26;

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "netivim-shetach", title: "נתיבים שטח", version: "1.0.0" };
const INSTRUCTIONS = `This connector is Netivim's field-management system (נתיבים שטח): tasks, contacts/partners, events, leads, coordinators, dashboards and reports.
All actions run as the connected user with exactly their in-app permissions, and are written to the audit log under their name.
Answer the user in Hebrew. Call whoami first to learn who is connected and the status/type labels.
Before any write that notifies people (task assignment, event approval, campaigns/newsletters) or deletes data, confirm with the user.
For anything without a dedicated tool, use api_catalog and then api_request.`;

function unauthorized(req: Request, description = "Bearer token required") {
  const origin = baseUrl(req);
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer realm="netivim", error="invalid_token", error_description="${description}", resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`,
      ...CORS,
    },
  });
}

function rpcResult(id: any, result: any) { return { jsonrpc: "2.0", id, result }; }
function rpcError(id: any, code: number, message: string) { return { jsonrpc: "2.0", id: id ?? null, error: { code, message } }; }

function makeCtx(req: NextRequest, user: SessionUser, sessionToken: string): ToolCtx {
  // Call our own API on the same deployment, as this user.
  const origin = req.nextUrl.origin;
  return {
    user,
    async call(method, path, opts = {}) {
      const url = new URL(path, origin);
      for (const [k, v] of Object.entries(opts.query || {})) {
        if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
      }
      const res = await fetch(url, {
        method,
        headers: {
          cookie: `${SESSION_COOKIE}=${sessionToken}`,
          "content-type": "application/json",
          accept: "application/json",
          "x-netivim-via": "mcp",
        },
        body: opts.body === undefined || method === "GET" ? undefined : JSON.stringify(opts.body),
        cache: "no-store",
      });
      const text = await res.text();
      let data: any;
      try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 2000) }; }
      if (!res.ok) {
        const msg = data?.error || data?.message || `HTTP ${res.status}`;
        const extra = data?.duplicate ? ` (כפילות: ${JSON.stringify(data.duplicate)})` : "";
        throw new ToolError(`${msg}${extra} [${res.status} ${method} ${url.pathname}]`);
      }
      return data;
    },
  };
}

async function handle(msg: any, req: NextRequest, user: SessionUser, ctx: () => Promise<ToolCtx>) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;

  if (msg?.jsonrpc !== "2.0" || typeof method !== "string") {
    return isNotification ? null : rpcError(id, -32600, "Invalid Request");
  }
  if (method.startsWith("notifications/")) return null;

  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return rpcResult(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, {
        tools: TOOLS.map(t => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })),
      });
    case "tools/call": {
      const tool = TOOL_MAP.get(params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const out = await tool.run(params?.arguments || {}, await ctx());
        const text = typeof out === "string" ? out : JSON.stringify(out);
        // Keep responses inside a sane size for the model.
        const MAX = 90_000;
        const body = text.length > MAX ? text.slice(0, MAX) + `\n…[קוצר: ${text.length} תווים. צמצמו עם limit/offset או סינון]` : text;
        return rpcResult(id, { content: [{ type: "text", text: body }], isError: false });
      } catch (e: any) {
        const message = e instanceof ToolError ? e.message : `שגיאה פנימית: ${e?.message || e}`;
        if (!(e instanceof ToolError)) console.error("[mcp tool]", tool.name, user.email, e);
        return rpcResult(id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    case "resources/list":
      return rpcResult(id, { resources: [] });
    case "prompts/list":
      return rpcResult(id, { prompts: [] });
    default:
      return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") || "";
  const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!token) return unauthorized(req);
  const found = await userFromAccessToken(token);
  if (!found) return unauthorized(req, "The access token is invalid or expired");
  const { user } = found;

  let payload: any;
  try { payload = await req.json(); } catch {
    return Response.json(rpcError(null, -32700, "Parse error"), { status: 400, headers: CORS });
  }

  // The internal session is minted lazily (only tools/call needs it) and lives 5 minutes.
  let ctxPromise: Promise<ToolCtx> | null = null;
  const ctx = () => (ctxPromise ??= signSession(user, "5m").then(t => makeCtx(req, user, t)));

  const batch = Array.isArray(payload);
  const msgs: any[] = batch ? payload : [payload];
  const results = (await Promise.all(msgs.map(m => handle(m, req, user, ctx)))).filter(Boolean);

  if (!results.length) return new Response(null, { status: 202, headers: CORS });
  return Response.json(batch ? results : results[0], { headers: { ...CORS, "Cache-Control": "no-store" } });
}

// Stateless server: no server-initiated SSE stream, no sessions to delete.
export async function GET() {
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST", ...CORS } });
}
export async function DELETE() {
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST", ...CORS } });
}
export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
