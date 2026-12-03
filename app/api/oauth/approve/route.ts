import { NextRequest } from "next/server";
import sql from "@/lib/db";
import { realCurrentUser } from "@/lib/auth-server";
import { isBlockedEmail } from "@/lib/user-status";
import { logAudit } from "@/lib/audit";
import { getClient, randomToken, sha256, json, baseUrl, CODE_TTL_SEC, SCOPE } from "@/lib/mcp/oauth";

/**
 * Consent backend for /oauth/authorize. Behind the normal session
 * (middleware), so only a logged-in user can approve, and only for
 * themselves. realCurrentUser: a chief admin in "view as" preview still
 * connects as themselves, never as the previewed role.
 */

async function me(req: NextRequest) {
  const u = await realCurrentUser(req);
  if (!u || (await isBlockedEmail(u.email))) return null;
  return u;
}

async function validate(clientId: string, redirectUri: string) {
  const client = await getClient(clientId);
  if (!client) return { error: "האפליקציה שמבקשת גישה אינה רשומה. נסו להוסיף את המחבר מחדש." };
  if (!client.redirect_uris.includes(redirectUri)) return { error: "כתובת החזרה אינה תואמת לאפליקציה הרשומה." };
  return { client };
}

// GET — consent screen data: who is asking, and where the user will be sent back to.
export async function GET(req: NextRequest) {
  const user = await me(req);
  if (!user) return json({ error: "לא מחובר" }, 401);
  const sp = req.nextUrl.searchParams;
  const v = await validate(sp.get("client_id") || "", sp.get("redirect_uri") || "");
  if ("error" in v) return json({ error: v.error }, 400);
  let host = "";
  try { host = new URL(sp.get("redirect_uri")!).host; } catch { /* validated above */ }
  return json({
    user: { name: user.name, email: user.email, role: user.role },
    client: { name: v.client!.client_name || "אפליקציה חיצונית", redirect_host: host },
  });
}

// POST — the user's decision. Returns the URL to send the browser to.
export async function POST(req: NextRequest) {
  // CSRF: the decision must come from our own consent page.
  const origin = req.headers.get("origin");
  if (origin && origin !== baseUrl(req) && origin !== req.nextUrl.origin) return json({ error: "מקור לא מורשה" }, 403);

  const user = await me(req);
  if (!user) return json({ error: "לא מחובר" }, 401);
  const d = await req.json().catch(() => ({} as any));
  const v = await validate(String(d.client_id || ""), String(d.redirect_uri || ""));
  if ("error" in v) return json({ error: v.error }, 400);

  const back = new URL(String(d.redirect_uri));
  if (d.state) back.searchParams.set("state", String(d.state));
  back.searchParams.set("iss", baseUrl(req));

  if (d.decision !== "approve") {
    back.searchParams.set("error", "access_denied");
    return json({ redirect: back.toString() });
  }
  if (!d.code_challenge || (d.code_challenge_method && d.code_challenge_method !== "S256")) {
    back.searchParams.set("error", "invalid_request");
    back.searchParams.set("error_description", "PKCE S256 is required");
    return json({ redirect: back.toString() });
  }

  const code = randomToken(32);
  await sql`
    INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, expires_at)
    VALUES (${await sha256(code)}, ${v.client!.client_id}, ${user.id}, ${String(d.redirect_uri)}, ${String(d.code_challenge)},
            ${SCOPE}, now() + make_interval(secs => ${CODE_TTL_SEC}))`;
  logAudit({ entityType: "user", entityId: user.id, action: "update", actorId: user.id, actorName: user.name, actorEmail: user.email,
             summary: `חיבור Claude (MCP) אושר: ${v.client!.client_name || v.client!.client_id}` });

  back.searchParams.set("code", code);
  return json({ redirect: back.toString() });
}

// DELETE — disconnect: revokes every connector token of the current user.
export async function DELETE(req: NextRequest) {
  const user = await me(req);
  if (!user) return json({ error: "לא מחובר" }, 401);
  const rows = await sql`UPDATE oauth_tokens SET revoked_at=now() WHERE user_id=${user.id} AND revoked_at IS NULL RETURNING id`;
  return json({ ok: true, revoked: rows.length });
}
