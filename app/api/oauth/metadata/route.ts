import { authServerMetadata, baseUrl, json, CORS } from "@/lib/mcp/oauth";

// Served at /.well-known/oauth-authorization-server (rewrite in next.config.ts).
export async function GET(req: Request) {
  return json(authServerMetadata(baseUrl(req)), 200, { "Cache-Control": "public, max-age=3600" });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
