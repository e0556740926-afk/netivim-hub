import sql from "@/lib/db";
import { CORS, sha256 } from "@/lib/mcp/oauth";

/** RFC 7009 token revocation — always answers 200, as the spec requires. */
export async function POST(req: Request) {
  try {
    const text = await req.text();
    const p = (req.headers.get("content-type") || "").includes("json")
      ? JSON.parse(text || "{}")
      : Object.fromEntries(new URLSearchParams(text));
    const token = String(p.token || "");
    if (token) {
      const h = await sha256(token);
      await sql`UPDATE oauth_tokens SET revoked_at=now() WHERE (access_hash=${h} OR refresh_hash=${h}) AND revoked_at IS NULL`;
    }
  } catch { /* ignore — revocation is best-effort */ }
  return new Response(null, { status: 200, headers: CORS });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
