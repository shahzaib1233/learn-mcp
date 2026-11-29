import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/password";
import { isAllowedRedirectUri } from "../src/redirects";
import { notePrefix } from "../src/tenant";
import { MCP_URL, connect, mcpCall, newConnection, send, signUp, type Connection } from "./helpers";

// Put a person into someone else's company with a role, the way an invitation would
// (the invitation e-mail itself is out of scope for this step).
async function addToCompany(orgId: string, userId: string, role: "member" | "admin") {
  await env.AUTH_DB.prepare(
    'INSERT INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?1,?2,?3,?4,?5)',
  )
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

const makeNote = async (c: Connection, title: string, body = "Some note text") => {
  const reply = await c.callTool("create_note", { title, body });
  expect(reply.result.isError).toBeFalsy();
  return reply.result.structuredContent.id as string;
};

describe("sign-in protects /mcp", () => {
  it("answers 401 with a pointer to the discovery document when there is no token", async () => {
    const { status, response } = await mcpCall(undefined, "tools/list");
    expect(status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${new URL(MCP_URL).origin}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("refuses a made-up token and a token that is not ours", async () => {
    for (const token of ["not-a-token", "a.b.c", "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0."]) {
      const { status } = await mcpCall(token, "tools/list");
      expect(status, token).toBe(401);
    }
  });

  it("refuses a token whose signature was tampered with", async () => {
    const alice = await newConnection("tamper");
    const [header, payload, signature] = alice.accessToken.split(".");
    // Same signature, but the payload now names a different company.
    const forged = JSON.parse(atob(payload!.replaceAll("-", "+").replaceAll("_", "/")));
    forged.org_id = "someone-elses-company";
    const forgedPayload = btoa(JSON.stringify(forged)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    expect((await mcpCall(`${header}.${forgedPayload}.${signature}`, "tools/list")).status).toBe(401);
  });

  it("will not start a sign-in for any resource except /mcp", async () => {
    const person = await signUp("Resource Tester", `resource-${crypto.randomUUID().slice(0, 8)}@example.com`);
    const registered = await send("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({
        client_name: "x",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id } = (await registered.json()) as { client_id: string };
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      scope: "openid",
      state: "s",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: "https://other-api.example.com/mcp",
    });
    const response = await send(`/api/auth/oauth2/authorize?${query}`, { cookie: person.cookie });
    const location = new URL(response.headers.get("location") ?? "http://missing");
    // The client is sent back to its own redirect address with an error, never a code.
    expect(location.origin + location.pathname).toBe("https://claude.ai/api/mcp/auth_callback");
    expect(location.searchParams.get("error")).toBeTruthy();
    expect(location.searchParams.get("code")).toBeNull();
  });

  it("accepts a valid token and names the server", async () => {
    const alice = await newConnection("alice");
    const reply = await alice.rpc("tools/list");
    expect(reply.status).toBe(200);
    expect(reply.body.result.tools.length).toBeGreaterThan(0);
  });

  it("keeps the same company when the token is refreshed", async () => {
    const alice = await newConnection("refresh");
    expect(alice.refreshToken).toBeTruthy();
    const response = await send("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: alice.refreshToken!,
        client_id: alice.clientId,
        resource: MCP_URL,
      }).toString(),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const { access_token } = (await response.json()) as { access_token: string };
    const claims = JSON.parse(atob(access_token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/")));
    expect(claims.org_id).toBe(alice.orgId);
    expect((await mcpCall(access_token, "tools/list")).status).toBe(200);
  });
});

describe("discovery", () => {
  it("publishes protected-resource metadata that names the authorization server", async () => {
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const body = (await (await send(path)).json()) as Record<string, unknown>;
      expect(body.resource).toBe(MCP_URL);
      expect(body.authorization_servers).toEqual(["http://localhost/api/auth"]);
    }
  });

  it("publishes authorization-server metadata at every place a client may look", async () => {
    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/api/auth",
      "/.well-known/openid-configuration",
      "/.well-known/openid-configuration/api/auth",
      "/api/auth/.well-known/oauth-authorization-server",
    ]) {
      const response = await send(path);
      expect(response.status, path).toBe(200);
      const meta = (await response.json()) as Record<string, unknown>;
      expect(meta.issuer, path).toBe("http://localhost/api/auth");
      expect(meta.authorization_endpoint).toBeTruthy();
      expect(meta.token_endpoint).toBeTruthy();
      expect(meta.registration_endpoint).toBeTruthy();
      expect(meta.code_challenge_methods_supported).toContain("S256");
    }
  });
});

describe("client registration", () => {
  const register = (redirect_uris: unknown) =>
    send("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({ client_name: "x", redirect_uris, token_endpoint_auth_method: "none" }),
    });

  it("only lets known AI apps and local tools register", async () => {
    expect((await register(["https://claude.ai/api/mcp/auth_callback"])).status).toBe(201);
    expect((await register(["https://chatgpt.com/connector/oauth/abc123"])).status).toBe(201);
    for (const bad of [
      ["https://evil.example.com/callback"],
      ["https://claude.ai.evil.example.com/cb"],
      ["http://claude.ai/cb"],
      ["javascript:alert(1)"],
      ["https://user:pass@claude.ai/cb"],
      [],
      "https://claude.ai/cb",
    ]) {
      expect((await register(bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("accepts an app that asks for scopes we do not offer, and gives it only the ones we do", async () => {
    const response = await send("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "none",
        scope: "openid profile mcp admin offline_access",
      }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const body = (await response.json()) as { scope: string };
    const granted = body.scope.split(" ");
    expect(granted).toContain("openid");
    expect(granted).not.toContain("mcp");
    expect(granted).not.toContain("admin");
  });

  it("does not let a registering client skip the consent screen", async () => {
    const person = await signUp("Consent Tester", `consent-${crypto.randomUUID().slice(0, 8)}@example.com`);
    const registered = await send("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Pushy app",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "none",
        skip_consent: true,
        skipConsent: true,
      }),
    });
    // Either the request is refused outright, or the client is created WITHOUT the right to skip consent.
    if (registered.status >= 400) return;
    const { client_id } = (await registered.json()) as { client_id: string };
    const row = await env.AUTH_DB.prepare('SELECT "skipConsent" AS skip FROM "oauthClient" WHERE "clientId" = ?1').bind(client_id).first<{ skip: number | null }>();
    expect(row?.skip ?? 0).toBe(0);
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      scope: "openid",
      state: "s",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: MCP_URL,
    });
    const response = await send(`/api/auth/oauth2/authorize?${query}`, { cookie: person.cookie });
    expect(new URL(response.headers.get("location") ?? "/missing", "http://localhost").pathname).toBe("/consent");
  });

  it("checks redirect addresses by host, not by text", () => {
    expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:6274/oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("https://notclaude.ai/cb")).toBe(false);
    expect(isAllowedRedirectUri("https://evil.com/?https://claude.ai")).toBe(false);
  });
});

describe("companies and roles", () => {
  it("gives a new user a personal company and makes them its admin", async () => {
    const alice = await newConnection("alice");
    const row = await env.AUTH_DB.prepare('SELECT "role" FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2')
      .bind(alice.person.userId, alice.orgId)
      .first<{ role: string }>();
    expect(row?.role).toBe("admin");
    const members = await alice.callTool("list_company_members");
    expect(members.result.structuredContent.members).toHaveLength(1);
    expect(members.result.structuredContent.members[0]).toMatchObject({ userId: alice.person.userId, role: "admin" });
  });

  it("does not let people create companies through the API", async () => {
    const person = await signUp("Founder", `founder-${crypto.randomUUID().slice(0, 8)}@example.com`);
    const response = await send("/api/auth/organization/create", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({ name: "Sneaky", slug: `sneaky-${crypto.randomUUID().slice(0, 8)}` }),
      cookie: person.cookie,
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("makes a member's tool call to list_company_members fail with a 403-style error", async () => {
    const alice = await newConnection("alice");
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "member");
    const bobAtAlices = await connect(bob, { companyId: alice.orgId });
    expect(bobAtAlices.orgId).toBe(alice.orgId);

    const denied = await bobAtAlices.callTool("list_company_members");
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0].text).toContain("403");
    expect(JSON.stringify(denied)).not.toContain(alice.person.email);

    // The admin can, and sees both people (and only people in this company).
    const allowed = await alice.callTool("list_company_members");
    const roles = Object.fromEntries(
      allowed.result.structuredContent.members.map((m: { userId: string; role: string }) => [m.userId, m.role]),
    );
    expect(roles).toEqual({ [alice.person.userId]: "admin", [bob.userId]: "member" });
  });

  it("lets a person with two companies choose which one to connect, and keeps them apart", async () => {
    const alice = await newConnection("alice");
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "member");

    const atAlices = await connect(bob, { companyId: alice.orgId });
    const ownCompany = await env.AUTH_DB.prepare(`SELECT "organizationId" AS id FROM "member" WHERE "userId" = ?1 AND "role" = 'admin'`)
      .bind(bob.userId)
      .first<{ id: string }>();
    const atOwn = await connect(bob, { companyId: ownCompany!.id });
    expect(atAlices.orgId).toBe(alice.orgId);
    expect(atOwn.orgId).not.toBe(alice.orgId);

    // Bob's notes in each company live in different places.
    const inAlices = await makeNote(atAlices, "Bob at Alice's");
    expect((await atOwn.callTool("get_note", { id: inAlices })).result.isError).toBe(true);
    const own = await atOwn.callTool("list_notes");
    expect(own.result.structuredContent.notes).toEqual([]);
  });

  it("will not let a person pick a company they do not belong to", async () => {
    const alice = await newConnection("alice");
    const mallory = await signUp("Mallory", `mallory-${crypto.randomUUID().slice(0, 8)}@example.com`);
    const response = await send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify({ organizationId: alice.orgId }),
      cookie: mallory.cookie,
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("checks membership on every call: removal and demotion take effect on the next request", async () => {
    const alice = await newConnection("alice");
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "admin");
    const bobAtAlices = await connect(bob, { companyId: alice.orgId });

    // Bob is an admin today ...
    expect((await bobAtAlices.callTool("list_company_members")).result.isError).toBeFalsy();

    // ... demoted: the same token no longer works for admin tools.
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = \'member\' WHERE "userId" = ?1 AND "organizationId" = ?2')
      .bind(bob.userId, alice.orgId)
      .run();
    expect((await bobAtAlices.callTool("list_company_members")).result.isError).toBe(true);
    expect((await bobAtAlices.callTool("list_notes")).result.isError).toBeFalsy();

    // ... removed: the same token is refused outright (HTTP 403), for every call.
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2')
      .bind(bob.userId, alice.orgId)
      .run();
    const gone = await bobAtAlices.rpc("tools/call", { name: "list_notes", arguments: {} });
    expect(gone.status).toBe(403);
    expect((await bobAtAlices.rpc("tools/list")).status).toBe(403);
  });
});

describe("tenant isolation", () => {
  it("never lets one company see, read or delete another company's notes", async () => {
    const alice = await newConnection("alice");
    const eve = await newConnection("eve");
    expect(alice.orgId).not.toBe(eve.orgId);
    const secret = await makeNote(alice, "Alice secret", "Only Alice may read this");

    const eves = await eve.callTool("list_notes");
    expect(eves.result.structuredContent.notes).toEqual([]);
    const read = await eve.callTool("get_note", { id: secret });
    expect(read.result.isError).toBe(true);
    expect(JSON.stringify(read)).not.toContain("Only Alice may read this");
    expect((await eve.callTool("delete_note", { id: secret })).result.isError).toBe(true);

    const viaResource = await eve.rpc("resources/read", { uri: `note://${secret}` });
    expect(viaResource.body.error).toBeTruthy();
    const resources = await eve.rpc("resources/list");
    expect(resources.body.result.resources).toEqual([]);

    // Alice's note is still there.
    expect((await alice.callTool("get_note", { id: secret })).result.structuredContent.body).toBe("Only Alice may read this");
  });

  it("keeps two people in the same company apart too", async () => {
    const alice = await newConnection("alice");
    const bob = await signUp("Bob", `bob-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await addToCompany(alice.orgId, bob.userId, "member");
    const bobAtAlices = await connect(bob, { companyId: alice.orgId });

    const aliceNote = await makeNote(alice, "Alice only");
    expect((await bobAtAlices.callTool("get_note", { id: aliceNote })).result.isError).toBe(true);
    expect((await bobAtAlices.callTool("list_notes")).result.structuredContent.notes).toEqual([]);
  });

  it("stores each note under org:<orgId>:user:<userId>:note:<id>", async () => {
    const alice = await newConnection("alice");
    const id = await makeNote(alice, "Key check");
    const keys = await env.NOTES.list({ prefix: `org:${alice.orgId}:user:${alice.person.userId}:` });
    expect(keys.keys.map((k) => k.name)).toEqual([`org:${alice.orgId}:user:${alice.person.userId}:note:${id}`]);
  });

  it("has no tool, resource or prompt that takes a company or user id", async () => {
    const alice = await newConnection("alice");
    const { tools } = (await alice.rpc("tools/list")).body.result;
    for (const tool of tools) {
      const names = Object.keys(tool.inputSchema.properties ?? {}).map((n) => n.toLowerCase());
      for (const name of names) expect(name, `${tool.name}.${name}`).not.toMatch(/org|company|tenant|user|owner|account/);
    }
    const { prompts } = (await alice.rpc("prompts/list")).body.result;
    for (const prompt of prompts) {
      for (const arg of prompt.arguments ?? []) expect(arg.name).not.toMatch(/org|company|tenant|user|owner|account/);
    }
  });

  it("refuses ids that could escape a key prefix", () => {
    expect(() => notePrefix({ orgId: "a:user:b", userId: "x" })).toThrow();
    expect(() => notePrefix({ orgId: "a", userId: "b:note:c" })).toThrow();
    expect(() => notePrefix({ orgId: "", userId: "x" })).toThrow();
    expect(notePrefix({ orgId: "orgA", userId: "userB" })).toBe("org:orgA:user:userB:note:");
  });
});

describe("what the sign-in pages rely on", () => {
  // These are the calls the small pages in src/pages.ts make, in the order a browser makes them.
  const json = (body: unknown, cookie?: string) => ({
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify(body),
    cookie,
  });

  async function startSignIn() {
    const registered = await send("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Page Test App", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" }),
    });
    const { client_id } = (await registered.json()) as { client_id: string };
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      scope: "openid profile email offline_access",
      state: "s",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: MCP_URL,
    });
    // No session yet, so a browser is sent to the sign-in page with a signed query string.
    const response = await send(`/api/auth/oauth2/authorize?${query}`);
    const location = new URL(response.headers.get("location") ?? "/missing", "http://localhost");
    expect(location.pathname).toBe("/sign-in");
    const names = new Set(location.searchParams.getAll("ba_param"));
    const signed = new URLSearchParams();
    for (const [key, value] of location.searchParams) if (key === "sig" || names.has(key)) signed.append(key, value);
    return { clientId: client_id, oauthQuery: signed.toString() };
  }

  it("signs a new person up from the sign-in page and carries on to the consent page", async () => {
    const { oauthQuery, clientId } = await startSignIn();
    const email = `page-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const up = await send("/api/auth/sign-up/email", json({ name: "Page Tester", email, password: "a-long-test-password", oauth_query: oauthQuery }));
    expect(up.status, await up.clone().text()).toBe(200);
    const { url } = (await up.json()) as { url?: string };
    expect(new URL(url ?? "http://missing", "http://localhost").pathname).toBe("/consent");

    // The consent page then asks for the app's name, the company and the person.
    const cookie = up.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const client = (await (await send(`/api/auth/oauth2/public-client?client_id=${clientId}`, { cookie })).json()) as { client_name?: string };
    expect(client.client_name).toBe("Page Test App");
    const companies = (await (await send("/api/auth/organization/list", { cookie })).json()) as { id: string; name: string }[];
    expect(companies).toHaveLength(1);
    expect(companies[0]!.name).toContain("Page Tester");
    const session = (await (await send("/api/auth/get-session", { cookie })).json()) as { user: { email: string } };
    expect(session.user.email).toBe(email);
  });

  it("signs an existing person in from the sign-in page", async () => {
    const email = `again-${crypto.randomUUID().slice(0, 8)}@example.com`;
    await signUp("Again", email);
    const { oauthQuery } = await startSignIn();
    const response = await send("/api/auth/sign-in/email", json({ email, password: "a-long-test-password", oauth_query: oauthQuery }));
    expect(response.status, await response.clone().text()).toBe(200);
    const { url } = (await response.json()) as { url?: string };
    expect(new URL(url ?? "http://missing", "http://localhost").pathname).toBe("/consent");
  });

  it("sends a person with two companies to the company page after sign-in, and on to consent after they choose", async () => {
    const alice = await newConnection("alice");
    const email = `two-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const bob = await signUp("Two Companies", email);
    await addToCompany(alice.orgId, bob.userId, "member");

    const { oauthQuery } = await startSignIn();
    const signIn = await send("/api/auth/sign-in/email", json({ email, password: "a-long-test-password", oauth_query: oauthQuery }));
    expect(signIn.status, await signIn.clone().text()).toBe(200);
    const { url } = (await signIn.json()) as { url: string };
    const page = new URL(url, "http://localhost");
    expect(page.pathname).toBe("/select-company");
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

    // The company page lists both companies, then sets the choice and continues.
    const companies = (await (await send("/api/auth/organization/list", { cookie })).json()) as { id: string }[];
    expect(companies.map((c) => c.id)).toContain(alice.orgId);
    expect(companies).toHaveLength(2);
    const names = new Set(page.searchParams.getAll("ba_param"));
    const signed = new URLSearchParams();
    for (const [key, value] of page.searchParams) if (key === "sig" || names.has(key)) signed.append(key, value);
    expect((await send("/api/auth/organization/set-active", json({ organizationId: alice.orgId }, cookie))).status).toBe(200);
    const next = await send("/api/auth/oauth2/continue", json({ postLogin: true, oauth_query: signed.toString() }, cookie));
    expect(next.status, await next.clone().text()).toBe(200);
    expect(new URL(((await next.json()) as { url: string }).url, "http://localhost").pathname).toBe("/consent");
  });
});

describe("passwords and pages", () => {
  it("hashes passwords with a random salt and checks them", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash).not.toContain("correct horse");
    expect(await hashPassword("correct horse battery staple")).not.toBe(hash);
    expect(await verifyPassword({ hash, password: "correct horse battery staple" })).toBe(true);
    expect(await verifyPassword({ hash, password: "wrong horse battery staple" })).toBe(false);
    expect(await verifyPassword({ hash: "garbage", password: "x" })).toBe(false);
  });

  it("signs a person in with the right password only", async () => {
    const email = `signin-${crypto.randomUUID().slice(0, 8)}@example.com`;
    await signUp("Sign In", email);
    const headers = { "content-type": "application/json", origin: "http://localhost" };
    const good = await send("/api/auth/sign-in/email", { method: "POST", headers, body: JSON.stringify({ email, password: "a-long-test-password" }) });
    const bad = await send("/api/auth/sign-in/email", { method: "POST", headers, body: JSON.stringify({ email, password: "not-the-password" }) });
    expect(good.status).toBe(200);
    expect(bad.status).toBe(401);
  });

  it("serves the sign-in, company and consent pages with a strict content security policy", async () => {
    for (const path of ["/sign-in", "/select-company", "/consent"]) {
      const response = await send(path);
      expect(response.status, path).toBe(200);
      const csp = response.headers.get("content-security-policy") ?? "";
      const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
      expect(nonce, path).toBeTruthy();
      const html = await response.text();
      expect(html).toContain(`<script nonce="${nonce}">`);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-inline");
    }
  });

  it("keeps tokens, cookies and secrets out of the sign-in page", async () => {
    const html = await (await send("/sign-in")).text();
    expect(html).not.toContain("test-only-secret");
  });
});
