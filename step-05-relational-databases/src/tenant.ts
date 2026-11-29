// Who is calling.
//
// The company (orgId), the user and the role are worked out ONCE per request, in
// src/identity.ts, from the verified access token and the membership table.
// Everything that touches data receives an Identity. No tool ever takes a company or
// user id as input.

export type Role = "member" | "admin";

export interface Identity {
  userId: string;
  orgId: string;
  /** Looked up in the membership table on this request, not copied from the token. */
  role: Role;
}

// Ids come from Better Auth (letters, digits, "_" and "-"). They end up in SQL parameters,
// cache keys and (from step 11) object names, and a key such as org:<orgId>:user:<userId>
// is only safe if no id can contain ":". So every id is checked before it is used.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function assertSafeId(kind: string, value: unknown): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new Error(`Refusing an unsafe ${kind}.`);
  return value;
}

export const isAdmin = (identity: Identity) => identity.role === "admin";
