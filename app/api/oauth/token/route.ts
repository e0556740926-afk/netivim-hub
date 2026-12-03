import sql from "@/lib/db";
import { CORS, json, oauthError, getClient, sha256, safeEqual, issueTokens, loadActiveUser, SCOPE } from "@/lib/mcp/oauth";

async function readParams(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") || "";
  const text = await req.text();
  if (type.includes("application/json")) {
    try { const o = JSON.parse(text); return Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, String(v)])); } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

/** Client authentication: public clients (PKCE) send only client_id; confidential ones must prove the secret. */
async function authenticateClient(req: Request, p: Record<string, string>) {
  let clientId = p.client_id || "";
  let secret = p.client_secret || "";
  const auth = req.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("basic ")) {
    try {
      const [id, sec] = atob(auth.slice(6).trim()).split(":");
      clientId = decodeURIComponent(id || "");
      secret = decodeURIComponent(sec || "");
    } catch { return null; }
  }
  const client = await getClient(clientId);
  if (!client) return null;
  if (client.client_secret_hash) {
    if (!secret) return null;
    if (!safeEqual(await sha256(secret), client.client_secret_hash)) return null;
  }
  return client;
}

export async function POST(req: Request) {
  const p = await readParams(req);
  const client = await authenticateClient(req, p);
  if (!client) return oauthError("invalid_client", "client authentication failed", 401);

  if (p.grant_type === "authorization_code") {
    if (!p.code || !p.code_verifier) return oauthError("invalid_request", "code and code_verifier are required");
    const codeHash = await sha256(p.code);
    // Single use, atomically: the UPDATE only succeeds for the first caller.
    const rows = await sql`
      UPDATE oauth_codes SET used_at=now()
      WHERE code_hash=${codeHash} AND used_at IS NULL AND expires_at > now()
      RETURNING client_id, user_id, redirect_uri, code_challenge, scope`;
    const c: any = rows[0];
    if (!c) return oauthError("invalid_grant", "code is invalid, expired or already used");
    if (c.client_id !== client.client_id) return oauthError("invalid_grant", "code was issued to another client");
    if (p.redirect_uri && p.redirect_uri !== c.redirect_uri) return oauthError("invalid_grant", "redirect_uri mismatch");
    const challenge = await sha256(p.code_verifier);
    if (!safeEqual(challenge, c.code_challenge)) return oauthError("invalid_grant", "PKCE verification failed");
    const user = await loadActiveUser(Number(c.user_id));
    if (!user) return oauthError("invalid_grant", "user is no longer active");
    return json(await issueTokens(client.client_id, user.id, c.scope || SCOPE));
  }

  if (p.grant_type === "refresh_token") {
    if (!p.refresh_token) return oauthError("invalid_request", "refresh_token is required");
    const rh = await sha256(p.refresh_token);
    // Rotation: the old pair is revoked as the new one is issued.
    const rows = await sql`
      UPDATE oauth_tokens SET revoked_at=now()
      WHERE refresh_hash=${rh} AND revoked_at IS NULL AND refresh_expires_at > now()
      RETURNING client_id, user_id, scope`;
    const t: any = rows[0];
    if (!t) return oauthError("invalid_grant", "refresh token is invalid or expired");
    if (t.client_id !== client.client_id) return oauthError("invalid_grant", "token was issued to another client");
    const user = await loadActiveUser(Number(t.user_id));
    if (!user) return oauthError("invalid_grant", "user is no longer active");
    return json(await issueTokens(client.client_id, user.id, t.scope || SCOPE));
  }

  return oauthError("unsupported_grant_type", "supported: authorization_code, refresh_token");
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
