import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { expect } from "vitest";
import worker from "../src/index";

// Test helpers that act like a real MCP client: they sign a person up, run the whole
// OAuth flow (register, authorize, choose a company, consent, token) against the
// Worker's real endpoints, and then call /mcp with the access token they get back.

const ORIGIN = "http://localhost";
export const MCP_URL = `${ORIGIN}/mcp`;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";

type Headers_ = Record<string, string>;

/** Send one request to the Worker, the way the internet would. */
export async function send(
  path: string,
  init: { method?: string; headers?: Headers_; body?: BodyInit | null; cookie?: string } = {},
): Promise<Response> {
  const headers = new Headers({
    // A real HTTP request always has Host. The MCP handler checks it on localhost endpoints.
    host: "localhost",
    ...init.headers,
  });
  if (init.cookie) headers.set("cookie", init.cookie);
  const request = new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body ?? null,
    redirect: "manual",
    // The cast gives the hand-built Request the type a real incoming request has.
  }) as Request<unknown, IncomingRequestCfProperties>;
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const jsonInit = (body: unknown, cookie?: string, headers: Headers_ = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
  body: JSON.stringify(body),
  cookie,
});

/** The "name=value" cookies from a response, merged into the ones we already hold. */
function mergeCookies(existing: string, response: Response): string {
  const jar = new Map(existing.split("; ").filter(Boolean).map((c) => [c.split("=")[0]!, c] as const));
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";")[0]!;
    jar.set(pair.split("=")[0]!, pair);
  }
  return [...jar.values()].join("; ");
}

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** The signed part of the query string the sign-in, company and consent pages hand back to Better Auth. */
function oauthQueryFrom(location: string): string {
  const params = new URL(location, ORIGIN).searchParams;
  const names = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [key, value] of params) if (key === "sig" || names.has(key)) out.append(key, value);
  return out.toString();
}

export interface Person {
  email: string;
  userId: string;
  cookie: string;
}

/** Create an account (which also creates the person's personal company) and keep the session cookie. */
export async function signUp(name: string, email: string): Promise<Person> {
  const response = await send("/api/auth/sign-up/email", jsonInit({ name, email, password: "a-long-test-password" }));
  expect(response.status, await response.clone().text()).toBe(200);
  const body = (await response.json()) as { user: { id: string } };
  return { email, userId: body.user.id, cookie: mergeCookies("", response) };
}

export interface Connection {
  person: Person;
  accessToken: string;
  refreshToken?: string;
  orgId: string;
  clientId: string;
  /** Call an MCP method as this person, the way Claude or ChatGPT would. */
  rpc(method: string, params?: Record<string, unknown>): Promise<{ status: number; body: any }>;
  callTool(name: string, args?: Record<string, unknown>): Promise<any>;
}

/** Register a client, run the authorization-code flow with PKCE, and exchange the code for an access token. */
export async function connect(
  person: Person,
  options: { companyId?: string; clientName?: string; redirectUri?: string; resource?: string } = {},
): Promise<Connection> {
  const redirectUri = options.redirectUri ?? REDIRECT_URI;

  // 1. The client registers itself (RFC 7591).
  const registered = await send(
    "/api/auth/oauth2/register",
    jsonInit({
      client_name: options.clientName ?? "Test MCP client",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  );
  expect(registered.status, await registered.clone().text()).toBe(201);
  const { client_id: clientId } = (await registered.json()) as { client_id: string };

  // 2. Send the person to authorize, with PKCE and the resource this token is for (RFC 8707).
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid profile email offline_access",
    state: "xyz",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: options.resource ?? MCP_URL,
  });
  let cookie = person.cookie;
  let response = await send(`/api/auth/oauth2/authorize?${authorize}`, { cookie });
  cookie = mergeCookies(cookie, response);
  let location = response.headers.get("location") ?? "";
  expect(response.status, await response.clone().text()).toBe(302);

  // 3. If the person belongs to several companies, they choose one on /select-company.
  if (new URL(location, ORIGIN).pathname === "/select-company") {
    const orgId = options.companyId;
    expect(orgId, "this person has several companies, so the test must choose one").toBeTruthy();
    const query = oauthQueryFrom(location);
    const active = await send("/api/auth/organization/set-active", jsonInit({ organizationId: orgId }, cookie));
    expect(active.status, await active.clone().text()).toBe(200);
    cookie = mergeCookies(cookie, active);
    const next = await send("/api/auth/oauth2/continue", jsonInit({ postLogin: true, oauth_query: query }, cookie));
    expect(next.status, await next.clone().text()).toBe(200);
    location = ((await next.json()) as { url: string }).url;
  }

  // 4. The person approves on /consent, and Better Auth gives back a one-time code.
  expect(new URL(location, ORIGIN).pathname).toBe("/consent");
  const consent = await send(
    "/api/auth/oauth2/consent",
    jsonInit({ accept: true, oauth_query: oauthQueryFrom(location) }, cookie),
  );
  expect(consent.status, await consent.clone().text()).toBe(200);
  const redirect = new URL(((await consent.json()) as { url: string }).url);
  expect(redirect.origin + redirect.pathname).toBe(redirectUri);
  expect(redirect.searchParams.get("state")).toBe("xyz");
  const code = redirect.searchParams.get("code")!;

  // 5. Trade the code (and the PKCE verifier) for tokens.
  const token = await send("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: MCP_URL,
    }).toString(),
  });
  expect(token.status, await token.clone().text()).toBe(200);
  const tokens = (await token.json()) as { access_token: string; refresh_token?: string };

  const orgId = JSON.parse(atob(tokens.access_token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))).org_id as string;
  const connection: Connection = {
    person,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    orgId,
    clientId,
    rpc: (method, params = {}) => mcpCall(tokens.access_token, method, params),
    callTool: async (name, args = {}) => {
      const { status, body } = await mcpCall(tokens.access_token, "tools/call", { name, arguments: args });
      expect(status).toBe(200);
      return body;
    },
  };
  return connection;
}

/** One JSON-RPC request to /mcp with a bearer token (or none). */
export async function mcpCall(token: string | undefined, method: string, params: Record<string, unknown> = {}, extraHeaders: Record<string, string> = {}) {
  const response = await send("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
  });
  const text = await response.text();
  // The handler answers with plain JSON or a one-event SSE stream, so accept both.
  const json = text.trimStart().startsWith("{")
    ? text
    : text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .find((data) => data.startsWith("{"));
  return { status: response.status, body: json ? JSON.parse(json) : null, response };
}

let counter = 0;
/** A fresh person (with a personal company) who is connected, ready to call tools. */
export async function newConnection(label = "user"): Promise<Connection> {
  counter += 1;
  const person = await signUp(`${label} ${counter}`, `${label}-${counter}-${crypto.randomUUID().slice(0, 8)}@example.com`);
  return connect(person);
}
