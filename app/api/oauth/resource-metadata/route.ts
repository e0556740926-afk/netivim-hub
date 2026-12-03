import { protectedResourceMetadata, baseUrl, json, CORS } from "@/lib/mcp/oauth";

// Served at /.well-known/oauth-protected-resource[/api/mcp] (rewrite in next.config.ts).
export async function GET(req: Request) {
  return json(protectedResourceMetadata(baseUrl(req)), 200, { "Cache-Control": "public, max-age=3600" });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
