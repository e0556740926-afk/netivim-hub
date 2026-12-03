import sql from "@/lib/db";
import { toSessionUser, SessionUser } from "@/lib/session";

/**
 * OAuth 2.1 authorization server for the Claude MCP connector.
 *
 * - Dynamic client registration (RFC 7591) — Claude registers itself.
 * - Authorization code + PKCE (S256 only), consent screen at /oauth/authorize
 *   behind the normal system login (password or Google).
 * - Opaque random tokens; only SHA-256 hashes are stored (oauth_* tables).
 * - Every MCP request re-loads the user row, so a user who is deactivated
 *   or deleted loses connector access immediately — no waiting for expiry.
 */

export const SCOPE = "netivim";
export const ACCESS_TTL_SEC = 60 * 60;            // 1 hour
export const REFRESH_TTL_SEC = 60 * 60 * 24 * 60; // 60 days
export const CODE_TTL_SEC = 5 * 60;               // 5 minutes

/** Public origin of the system. NEXTAUTH_URL is the canonical one (netivimportal.org). */
export function baseUrl(req?: Request): string {
  const env = process.env.NEXTAUTH_URL || process.env.URL;
  if (env) return env.replace(/\/+$/, "");
  if (req) return new URL(req.url).origin;
  return "http://localhost:3000";
}

export function randomToken(bytes = 32): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return base64url(a);
}

export function base64url(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256(input: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return base64url(d);
}

/** Constant-time-ish string compare for hashes of equal length. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** Redirect URIs we accept at registration: any https URL, or http on loopback (local dev tools). */
export function isAcceptableRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export interface OAuthClient {
  client_id: string;
  client_secret_hash: string | null;
  client_name: string;
  redirect_uris: string[];
}

export async function getClient(clientId: string): Promise<OAuthClient | null> {
  if (!clientId) return null;
  const rows = await sql`SELECT client_id, client_secret_hash, client_name, redirect_uris FROM oauth_clients WHERE client_id=${clientId} LIMIT 1`;
  return (rows[0] as OAuthClient) || null;
}

export async function loadActiveUser(userId: number): Promise<SessionUser | null> {
  const rows = await sql`SELECT * FROM users WHERE id=${userId} AND status='active' AND deleted_at IS NULL LIMIT 1`;
  return rows[0] ? toSessionUser(rows[0]) : null;
}

/** Issue a fresh access+refresh pair. Returns the plaintext tokens (shown to the client once). */
export async function issueTokens(clientId: string, userId: number, scope: string) {
  const access = "nva_" + randomToken(32);
  const refresh = "nvr_" + randomToken(32);
  const [ah, rh] = await Promise.all([sha256(access), sha256(refresh)]);
  await sql`
    INSERT INTO oauth_tokens (access_hash, refresh_hash, client_id, user_id, scope, access_expires_at, refresh_expires_at)
    VALUES (${ah}, ${rh}, ${clientId}, ${userId}, ${scope},
            now() + make_interval(secs => ${ACCESS_TTL_SEC}),
            now() + make_interval(secs => ${REFRESH_TTL_SEC}))`;
  return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: ACCESS_TTL_SEC, scope };
}

/** Resolve a Bearer access token to its (still active) user. */
export async function userFromAccessToken(token: string): Promise<{ user: SessionUser; clientId: string } | null> {
  if (!token || !token.startsWith("nva_")) return null;
  const h = await sha256(token);
  const rows = await sql`
    SELECT id, user_id, client_id FROM oauth_tokens
    WHERE access_hash=${h} AND revoked_at IS NULL AND access_expires_at > now() LIMIT 1`;
  const t: any = rows[0];
  if (!t) return null;
  const user = await loadActiveUser(Number(t.user_id));
  if (!user) return null;
  // Best-effort usage stamp; never blocks the request.
  sql`UPDATE oauth_tokens SET last_used_at=now() WHERE id=${t.id}`.catch(() => {});
  return { user, clientId: t.client_id };
}

/** Standard OAuth JSON error response. */
export function oauthError(error: string, description: string, status = 400): Response {
  return new Response(JSON.stringify({ error, error_description: description }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS },
  });
}

export const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS, ...extra },
  });
}

export function authServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    service_documentation: `${origin}/oauth/authorize`,
  };
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ["header"],
    scopes_supported: [SCOPE],
    resource_name: "נתיבים שטח",
  };
}
