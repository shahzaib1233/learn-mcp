import "./zod-first";
import { env } from "cloudflare:workers";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { getOAuthProtectedResourceMetadataUrl, requireBearerAuth, type AuthInfo } from "@modelcontextprotocol/server";
import { AUTH_BASE_PATH, createAuth, mcpResourceUrl, type Auth } from "./auth";
import { createTokenVerifier, identityFrom } from "./identity";
import { consentPage, selectCompanyPage, signInPage } from "./pages";
import { isAllowedRedirectUri } from "./redirects";
import { createEmbedder } from "./embed";
import { handleQueue } from "./queue";
import { createServer } from "./server";
import { routeTenant, type TenantDatabase } from "./tenants";
import { tenantObjectName, type Identity, type TenantContext } from "./tenant";

// ---------------------------------------------------------------------------
// One Worker, three jobs:
//   /api/auth/*  and  /.well-known/*   the OAuth server (Better Auth)
//   /sign-in, /select-company, /consent  the pages a person sees while connecting
//   /mcp                                 the MCP server, which needs a valid token
// ---------------------------------------------------------------------------

// Better Auth is built fresh for EVERY request. Its set-up work is a promise, and on
// Workers a promise made while one request runs cannot be finished by a later request
// ("This promise was created by a request that has since ended"). Keeping one instance
// at module level worked for the first request and then failed with Error 1101. Building
// it is cheap, and all the real state (users, sessions, keys, tokens) lives in D1.
const createRequestAuth = (): Auth =>
  createAuth(env.AUTH_DB, {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    // Rate limits need a client IP address, which only exists on the real internet.
    rateLimit: !env.BETTER_AUTH_URL.startsWith("http://localhost"),
  });

// Created once, when the Worker starts. For every request the handler calls the
// factory with the verified AuthInfo, which src/index.ts filled with the caller's
// Identity just before. Nothing about a person is kept in module scope.
const mcpHandler: StatelessMcpHandler = createMcpHandler(({ authInfo }) => {
  const tenant = authInfo?.extra?.tenant as { context: TenantContext; database: TenantDatabase } | undefined;
  if (!tenant) throw new Error("No verified tenant on this request.");
  return createServer({
    db: tenant.database.config,
    authDb: env.AUTH_DB,
    identity: tenant.context,
    cache: env.CACHE,
    databaseLabel: tenant.database.label,
    embedder: createEmbedder(env),
    // This user's own Durable Object. Its NAME comes from the verified company and user, never from tool input.
    userState: env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName(tenant.context))),
    importQueue: env.ORDER_IMPORTS,
  });
});

const PUBLIC_METADATA_HEADERS = { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" };

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers });
}

/** A 401 or 403 from /mcp. Browsers (such as the MCP Inspector) must be able to read the challenge. */
function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-expose-headers", "WWW-Authenticate");
  return new Response(response.body, { status: response.status, headers });
}

async function handleMcp(request: Request, ctx: ExecutionContext, auth: Auth): Promise<Response> {
  // Browsers send an OPTIONS preflight without a token; the MCP handler answers it.
  if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);

  const baseURL = env.BETTER_AUTH_URL;
  const gate = requireBearerAuth({
    verifier: createTokenVerifier(auth, baseURL),
    // Tells a client without a token where to find out how to sign in (RFC 9728).
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(new URL(mcpResourceUrl(baseURL))),
    // Only tokens issued for THIS server are accepted.
    expectedResource: new URL(mcpResourceUrl(baseURL)),
  });
  const verified: AuthInfo | Response = await gate(request);
  if (verified instanceof Response) return withCors(verified);

  // The token says which company and person. The membership table says whether they
  // still belong, and what role they have today.
  let identity: Identity | null;
  try {
    identity = await identityFrom(verified, env.AUTH_DB);
  } catch {
    return withCors(json({ error: "invalid_token", error_description: "The access token is not valid." }, 401));
  }
  if (!identity) {
    return withCors(
      json({ error: "forbidden", error_description: "You are not a member of the company this connection was made for. Disconnect and connect again." }, 403),
    );
  }

  // Which database holds this company's data? (Shared tier, or a dedicated one.) Tools never see the difference.
  let database: TenantDatabase;
  try {
    database = await routeTenant(env, identity.orgId);
  } catch (error) {
    console.error("tenant routing failed", error instanceof Error ? error.message : error);
    return withCors(json({ error: "temporarily_unavailable", error_description: "The server could not find this company's data. Try again in a moment." }, 503));
  }
  const context: TenantContext = { ...identity, tier: database.tier };
  return mcpHandler.fetch(request, { authInfo: { ...verified, extra: { ...verified.extra, tenant: { context, database } } } });
}

/** Discovery documents. Clients look for them in a few places, so each one answers at every spot. */
function handleWellKnown(url: URL, auth: Auth): Response | Promise<Response> | undefined {
  const { pathname } = url;
  const baseURL = env.BETTER_AUTH_URL;

  // Which authorization server protects /mcp (RFC 9728).
  if (pathname === "/.well-known/oauth-protected-resource" || pathname === "/.well-known/oauth-protected-resource/mcp") {
    return json(
      {
        resource: mcpResourceUrl(baseURL),
        authorization_servers: [`${baseURL}${AUTH_BASE_PATH}`],
        bearer_methods_supported: ["header"],
        resource_name: "Stockroom Sales",
      },
      200,
      PUBLIC_METADATA_HEADERS,
    );
  }

  // The authorization server's own metadata (RFC 8414 and OpenID Connect discovery),
  // which Better Auth serves under its base path.
  const match = /^\/\.well-known\/(oauth-authorization-server|openid-configuration)(\/api\/auth)?$/.exec(pathname);
  if (match) {
    const inner = new Request(`${baseURL}${AUTH_BASE_PATH}/.well-known/${match[1]}`, { method: "GET" });
    return auth
      .handler(inner)
      .then((response) => {
        const headers = new Headers(response.headers);
        for (const [name, value] of Object.entries(PUBLIC_METADATA_HEADERS)) headers.set(name, value);
        return new Response(response.body, { status: response.status, headers });
      });
  }
  return undefined;
}

const REGISTRATION_SCOPES = ["openid", "profile", "email", "offline_access"];

/**
 * Claude and ChatGPT register themselves (Dynamic Client Registration). Anyone on the
 * internet could do the same, so only AI apps we expect may register: their redirect
 * addresses must be on a known host (or localhost, for local testing tools).
 *
 * Returns either a refusal, or the registration request to pass on to Better Auth.
 * An app may ask for scopes we do not offer; instead of failing the whole registration,
 * we drop the ones we do not offer (it can only ever get the ones we do).
 */
async function checkRegistration(request: Request): Promise<Response | Request> {
  let body: Record<string, unknown>;
  try {
    body = (await request.clone().json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "The registration request must be JSON." }, 400);
  }
  const uris = body?.redirect_uris;
  // Logged so a refused app can be diagnosed (hosts only; nothing secret is in a registration).
  console.log(
    JSON.stringify({
      event: "client_registration",
      client_name: typeof body?.client_name === "string" ? body.client_name.slice(0, 60) : undefined,
      redirect_hosts: Array.isArray(uris) ? uris.map((u) => { try { return new URL(String(u)).host; } catch { return "invalid"; } }) : undefined,
      scope: body?.scope,
      fields: Object.keys(body ?? {}),
    }),
  );
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5 || !uris.every((u) => typeof u === "string" && isAllowedRedirectUri(u))) {
    return json({ error: "invalid_redirect_uri", error_description: "These redirect URIs are not allowed for this server." }, 400);
  }
  if (typeof body.scope === "string") {
    body.scope = body.scope.split(/s+/).filter((scope) => REGISTRATION_SCOPES.includes(scope)).join(" ");
    if (!body.scope) delete body.scope;
  }
  return new Request(request, { body: JSON.stringify(body) });
}

export default {
  // Queue messages arrive here (see src/queue.ts).
  async queue(batch) {
    await handleQueue(batch);
  },

  async fetch(request, _env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const auth = createRequestAuth();

    if (pathname === "/mcp") return handleMcp(request, ctx, auth);

    if (pathname.startsWith("/.well-known/")) {
      const response = await handleWellKnown(url, auth);
      if (response) return response;
    }

    if (pathname.startsWith(`${AUTH_BASE_PATH}/`)) {
      if (pathname === `${AUTH_BASE_PATH}/oauth2/register` && request.method === "POST") {
        const checked = await checkRegistration(request);
        if (checked instanceof Response) return checked;
        return auth.handler(checked);
      }
      return auth.handler(request);
    }

    if (request.method === "GET") {
      if (pathname === "/sign-in") return signInPage();
      if (pathname === "/select-company") return selectCompanyPage();
      if (pathname === "/consent") return consentPage();
      if (pathname === "/") {
        return new Response("Stockroom Sales MCP server. Add " + mcpResourceUrl(env.BETTER_AUTH_URL) + " as a connector.", {
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

// Durable Object classes must be exported from the Worker's main file.
export { UserState } from "./user-state";
