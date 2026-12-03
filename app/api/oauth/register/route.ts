import sql from "@/lib/db";
import { CORS, json, oauthError, randomToken, sha256, isAcceptableRedirectUri } from "@/lib/mcp/oauth";

/**
 * Dynamic Client Registration (RFC 7591). Claude calls this once when the
 * connector is added. Registering a client grants nothing by itself — every
 * user still has to log in and approve on the consent screen.
 */
export async function POST(req: Request) {
  let d: any;
  try { d = await req.json(); } catch { return oauthError("invalid_client_metadata", "גוף הבקשה אינו JSON תקין"); }

  const uris: string[] = Array.isArray(d?.redirect_uris) ? d.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10) return oauthError("invalid_redirect_uri", "redirect_uris is required (1-10)");
  if (!uris.every(isAcceptableRedirectUri)) return oauthError("invalid_redirect_uri", "redirect_uris must be https (or http on localhost)");

  const authMethod = String(d?.token_endpoint_auth_method || "none");
  if (!["none", "client_secret_post", "client_secret_basic"].includes(authMethod)) {
    return oauthError("invalid_client_metadata", "unsupported token_endpoint_auth_method");
  }

  const clientName = String(d?.client_name || "").slice(0, 120);
  const clientId = "nvc_" + randomToken(18);
  let clientSecret: string | undefined;
  let secretHash: string | null = null;
  if (authMethod !== "none") {
    clientSecret = "nvs_" + randomToken(32);
    secretHash = await sha256(clientSecret);
  }

  await sql`INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris)
            VALUES (${clientId}, ${secretHash}, ${clientName}, ${uris})`;

  return json({
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: clientName,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: authMethod,
  }, 201);
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
