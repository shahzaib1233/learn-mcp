import { z } from "zod";
import type { Identity, Role } from "./tenant";

// Reads the membership table that Better Auth's organization plugin keeps in D1.
// The company always comes from the Identity (the verified token), never from input.

/** Better Auth stores a user's roles as one comma-separated string, e.g. "admin" or "member,admin". */
export function toRole(stored: string): Role {
  const roles = stored.split(",").map((r) => r.trim());
  // Better Auth also has an "owner" role. Here an owner can do everything an admin can.
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

/** The person's CURRENT role in the company, or null if they are not (or no longer) a member. */
export async function roleInCompany(db: D1Database, userId: string, orgId: string): Promise<Role | null> {
  const row = await db
    .prepare('SELECT "role" FROM "member" WHERE "userId" = ?1 AND "organizationId" = ?2 LIMIT 1')
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row ? toRole(row.role) : null;
}

export const memberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(["member", "admin"]),
  joinedAt: z.string().describe("ISO 8601 time the person joined the company"),
});
export type Member = z.infer<typeof memberSchema>;

export const listMembersInput = z.object({
  limit: z.number().int().min(1).max(100).default(50).describe("How many people to return (1 to 100)"),
});

/** The people in the caller's own company, oldest first. */
export async function listMembers(db: D1Database, identity: Identity, limit: number): Promise<Member[]> {
  const { results } = await db
    .prepare(
      `SELECT m."userId" AS userId, u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
       FROM "member" m JOIN "user" u ON u."id" = m."userId"
       WHERE m."organizationId" = ?1
       ORDER BY m."createdAt" ASC LIMIT ?2`,
    )
    .bind(identity.orgId, limit)
    .all<{ userId: string; name: string; email: string; role: string; joinedAt: string }>();
  return results.map((row) => ({ ...row, role: toRole(row.role) }));
}
