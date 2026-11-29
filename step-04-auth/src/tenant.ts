// Who is calling, and where their data lives.
//
// The company (orgId), the user and the role are worked out ONCE per request, in
// src/identity.ts, from the verified access token and the membership table.
// Everything that touches data receives an Identity. No tool, resource or prompt
// ever takes a company or user id as input.

export type Role = "member" | "admin";

export interface Identity {
  userId: string;
  orgId: string;
  /** Looked up in the membership table on this request, not copied from the token. */
  role: Role;
}

// Ids come from Better Auth (letters, digits, "_" and "-"). A key such as
// org:<orgId>:user:<userId>:note:<id> is only safe if no id can contain ":",
// otherwise one company's prefix could match another company's keys.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function assertSafeId(kind: string, value: unknown): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new Error(`Refusing an unsafe ${kind}.`);
  return value;
}

/** The KV key prefix for one user's notes inside one company. */
export function notePrefix(identity: Pick<Identity, "orgId" | "userId">): string {
  return `org:${assertSafeId("company id", identity.orgId)}:user:${assertSafeId("user id", identity.userId)}:note:`;
}

export const isAdmin = (identity: Identity) => identity.role === "admin";
