// Who is calling, and where their data lives: the tenant module.
//
// The company (orgId), the user, the role and the tier are worked out ONCE per request, in src/index.ts,
// from the verified access token, the membership table and the tenants table. The result is a TenantContext.
// Everything that touches company data receives it. No tool, resource or prompt ever takes a company or user
// id as input, and every name that includes a company (a KV key, a Durable Object, a queue message, a log
// field) is built here, so the company is always part of it and never typed by hand.

export type Role = "member" | "admin";

/** shared: many companies in one database, kept apart by row-level security. enterprise: a database of its own. */
export type Tier = "shared" | "enterprise";

export interface Identity {
  userId: string;
  orgId: string;
  /** Looked up in the membership table on this request, not copied from the token. */
  role: Role;
}

/** Identity plus the company's tier. The one object every handler receives. */
export interface TenantContext extends Identity {
  tier: Tier;
}

// Ids come from Better Auth (letters, digits, "_" and "-"). They end up in SQL parameters, KV keys and
// object names, and a key such as org:<orgId>:user:<userId> is only safe if no id can contain ":" (or
// anything else that could make one company's prefix match another's). So every id is checked before it is used.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function assertSafeId(kind: string, value: unknown): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new Error(`Refusing an unsafe ${kind}.`);
  return value;
}

export const isAdmin = (ctx: Pick<Identity, "role">) => ctx.role === "admin";

// A key part is a short piece such as "settings" or "tier": letters, digits, "_", "-", ":" and "." only.
const KEY_PART = /^[A-Za-z0-9_.:-]{1,80}$/;

/**
 * A Workers KV key for company data: org:<orgId>:<part>:<part>...
 * The company always comes first, so a list with the prefix `org:<orgId>:` can only ever return that company's keys.
 */
export function tenantKey(ctx: Pick<Identity, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("A tenant key needs at least one part.");
  for (const part of parts) if (!KEY_PART.test(part)) throw new Error("Refusing an unsafe key part.");
  return ["org", assertSafeId("company id", ctx.orgId), ...parts].join(":");
}

/**
 * The name of a Durable Object for this caller (used from step 11): org:<orgId>:user:<userId> for one person's
 * state, or org:<orgId> for state shared by the whole company. Built from the verified ids, never from tool input.
 */
export function tenantObjectName(ctx: Identity, scope: "user" | "company" = "user"): string {
  const company = `org:${assertSafeId("company id", ctx.orgId)}`;
  return scope === "company" ? company : `${company}:user:${assertSafeId("user id", ctx.userId)}`;
}

/**
 * The envelope every piece of background work carries (a queue message, a Workflow run, a task, an event):
 * who it is for and which request started it. The handler re-checks it before touching data, because the
 * person may have been removed or demoted since (steps 12 to 16).
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function makeEnvelope(ctx: Identity, requestId: string): TenantEnvelope {
  return { orgId: assertSafeId("company id", ctx.orgId), userId: assertSafeId("user id", ctx.userId), requestId: assertSafeId("request id", requestId) };
}

/** Check an envelope that came back from a queue, a Workflow or a task: anything unexpected is refused. */
export function parseEnvelope(value: unknown): TenantEnvelope {
  if (typeof value !== "object" || value === null) throw new Error("Not a tenant envelope.");
  const { orgId, userId, requestId, ...extra } = value as Record<string, unknown>;
  if (Object.keys(extra).length > 0) throw new Error("A tenant envelope has only orgId, userId and requestId.");
  return {
    orgId: assertSafeId("company id", orgId),
    userId: assertSafeId("user id", userId),
    requestId: assertSafeId("request id", requestId),
  };
}
