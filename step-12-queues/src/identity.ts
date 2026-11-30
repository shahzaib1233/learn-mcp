import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { verifyBearerToken } from "better-auth/oauth2";
import { AUTH_BASE_PATH, mcpResourceUrl, type Auth } from "./auth";
import { roleInCompany } from "./members";
import { assertSafeId, type Identity } from "./tenant";

// Turns "a bearer token on a request" into "who is calling".
//
// Two checks, both on every request:
//   1. The token is genuine: signed by our own keys, issued by us, for THIS server
//      (the /mcp URL as its audience), made for OAuth access (not a browser session),
//      and not expired. A token made for some other server is refused.
//   2. The person is STILL a member of the company the token names, and we read
//      their role from the membership table now, not from the token. So removing
//      or demoting someone takes effect on their very next call.

export type { Identity };

const jwksCacheKey = {};

/** Verifies access tokens and describes who they belong to. */
export function createTokenVerifier(auth: Auth, baseURL: string): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      let payload;
      try {
        payload = await verifyBearerToken(token, {
          // Our own signing keys, read in-process (no HTTP call to ourselves).
          jwksFetch: async () => auth.api.getJwks(),
          jwksCacheKey,
          verifyOptions: {
            issuer: `${baseURL}${AUTH_BASE_PATH}`,
            audience: mcpResourceUrl(baseURL),
            // Only OAuth access tokens. Browser session tokens use the same keys.
            typ: "at+jwt",
            // Access tokens carry the client they were issued to ("azp").
            requiredClaims: ["azp", "sub", "exp", "org_id"],
          },
        });
      } catch {
        // Say nothing about why: a caller must not learn what to forge.
        throw new OAuthError(OAuthErrorCode.InvalidToken, "The access token is missing, expired or not valid for this server.");
      }
      return {
        token,
        clientId: String(payload.azp),
        scopes: typeof payload.scope === "string" ? payload.scope.split(" ") : [],
        expiresAt: payload.exp,
        resource: new URL(mcpResourceUrl(baseURL)),
        // The company the person chose when they connected (set by customAccessTokenClaims).
        extra: { userId: payload.sub, orgId: payload.org_id },
      };
    },
  };
}

/**
 * The caller's Identity for this request, or null when the person is no longer a
 * member of the company in their token (removed, or the company is gone).
 */
export async function identityFrom(authInfo: AuthInfo, authDb: D1Database): Promise<Identity | null> {
  const userId = assertSafeId("user id", authInfo.extra?.userId);
  const orgId = assertSafeId("company id", authInfo.extra?.orgId);
  const role = await roleInCompany(authDb, userId, orgId);
  return role ? { userId, orgId, role } : null;
}
