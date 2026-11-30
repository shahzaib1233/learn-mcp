import { z } from "zod";
import { forTenant, UserError, type DbConfig } from "./db";
import { toRole } from "./members";
import { assertSafeId, tenantKey, type TenantContext } from "./tenant";

// ---------------------------------------------------------------------------
// Company tools: which companies am I in, the company's settings, and who is in the company.
//
// People and roles live in the auth database (D1, Better Auth's organization tables). Settings live in the
// business database under row-level security, with a copy cached in Workers KV under org:<orgId>:settings.
// The company is always the one in the caller's token. None of these tools takes a company id.
// ---------------------------------------------------------------------------

const MAX_MEMBERS = 100;

// --- list_my_companies -----------------------------------------------------------------------------------

export const myCompaniesOutput = z.object({
  companies: z.array(z.object({ id: z.string(), name: z.string(), role: z.enum(["member", "admin"]), current: z.boolean() })),
  current: z.string().describe("The id of the company this connection speaks for"),
});

export async function listMyCompanies(authDb: D1Database, ctx: TenantContext) {
  const { results } = await authDb
    .prepare(
      `SELECT o."id" AS id, o."name" AS name, m."role" AS role
       FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
       WHERE m."userId" = ?1 ORDER BY m."createdAt" ASC LIMIT 50`,
    )
    .bind(ctx.userId)
    .all<{ id: string; name: string; role: string }>();
  return {
    companies: results.map((c) => ({ id: c.id, name: c.name, role: toRole(c.role), current: c.id === ctx.orgId })),
    current: ctx.orgId,
  };
}

// --- settings --------------------------------------------------------------------------------------------

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code such as USD or PKR"),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.number().min(0).max(1_000_000_000),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = { currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 0 };

export const getSettingsOutput = settingsSchema.extend({
  tier: z.enum(["shared", "enterprise"]),
  database: z.string().describe("Which database holds this company's data: 'shared' or the name of its dedicated database"),
  source: z.enum(["cache", "database"]),
});

export const updateSettingsInput = z
  .object({
    currency: settingsSchema.shape.currency.optional().describe("Three-letter currency code, e.g. USD or PKR"),
    fiscalYearStartMonth: settingsSchema.shape.fiscalYearStartMonth.optional().describe("Month the fiscal year starts (1 to 12)"),
    salesThreshold: settingsSchema.shape.salesThreshold.optional().describe("Order total above which a sale counts as large (0 or more)"),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Give at least one setting to change.");

const SETTINGS_CACHE_SECONDS = 300;

export async function getSettings(env: { CACHE: KVNamespace }, db: DbConfig, ctx: TenantContext, label: string) {
  const key = tenantKey(ctx, "settings");
  const cached = settingsSchema.safeParse(await env.CACHE.get(key, "json"));
  if (cached.success) return { ...cached.data, tier: ctx.tier, database: label, source: "cache" as const };

  const rows = await forTenant(db, ctx.orgId, {}, (q) =>
    q.query<{ currency: string; fiscal_year_start_month: number; sales_threshold: number }>(
      `SELECT currency, fiscal_year_start_month, sales_threshold::float8 AS sales_threshold FROM company_settings WHERE org_id = $1`,
      [ctx.orgId],
    ),
  );
  const settings: Settings = rows[0]
    ? { currency: rows[0].currency, fiscalYearStartMonth: rows[0].fiscal_year_start_month, salesThreshold: rows[0].sales_threshold }
    : DEFAULT_SETTINGS;
  await env.CACHE.put(key, JSON.stringify(settings), { expirationTtl: SETTINGS_CACHE_SECONDS });
  return { ...settings, tier: ctx.tier, database: label, source: "database" as const };
}

export async function updateSettings(
  env: { CACHE: KVNamespace },
  db: DbConfig,
  ctx: TenantContext,
  label: string,
  changes: z.infer<typeof updateSettingsInput>,
) {
  await forTenant(db, ctx.orgId, { write: true }, async (q) => {
    await q.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
       VALUES ($1, coalesce($2, 'USD'), coalesce($3, 1), coalesce($4, 0), $5)
       ON CONFLICT (org_id) DO UPDATE SET
         currency = coalesce($2, company_settings.currency),
         fiscal_year_start_month = coalesce($3, company_settings.fiscal_year_start_month),
         sales_threshold = coalesce($4, company_settings.sales_threshold),
         updated_at = now(), updated_by = $5`,
      [ctx.orgId, changes.currency ?? null, changes.fiscalYearStartMonth ?? null, changes.salesThreshold ?? null, ctx.userId],
    );
  });
  // The cached copy is now wrong: clear it, so the next read comes from the database.
  await env.CACHE.delete(tenantKey(ctx, "settings"));
  return getSettings(env, db, ctx, label);
}

// --- members: invite and remove --------------------------------------------------------------------------

export const inviteInput = z.object({
  email: z.string().trim().toLowerCase().email().max(254).describe("The person's email address"),
  role: z.enum(["member", "admin"]).default("member").describe("Their role in the company (default member)"),
});
export const inviteOutput = z.object({
  email: z.string(),
  role: z.enum(["member", "admin"]),
  status: z.enum(["added", "invited"]).describe("added: they already had an account and are now in the company. invited: they join when they sign up with this email."),
});

const INVITATION_DAYS = 7;

export async function inviteMember(authDb: D1Database, ctx: TenantContext, input: z.infer<typeof inviteInput>) {
  const existing = await authDb.prepare(`SELECT "id" FROM "user" WHERE "email" = ?1 LIMIT 1`).bind(input.email).first<{ id: string }>();
  const count = await authDb
    .prepare(`SELECT count(*) AS n FROM "member" WHERE "organizationId" = ?1`)
    .bind(ctx.orgId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_MEMBERS) throw new UserError(`This company already has ${MAX_MEMBERS} members, the most this server allows.`);
  const now = new Date();

  if (existing) {
    const already = await authDb
      .prepare(`SELECT 1 AS x FROM "member" WHERE "organizationId" = ?1 AND "userId" = ?2`)
      .bind(ctx.orgId, existing.id)
      .first();
    if (already) throw new UserError(`${input.email} is already in this company.`);
    await authDb
      .prepare(`INSERT INTO "member" ("id","organizationId","userId","role","createdAt") VALUES (?1,?2,?3,?4,?5)`)
      .bind(crypto.randomUUID().replaceAll("-", ""), ctx.orgId, existing.id, input.role, now.toISOString())
      .run();
    return { email: input.email, role: input.role, status: "added" as const };
  }

  // No account yet: leave an invitation. When someone signs up with this email, src/auth.ts adds them.
  await authDb
    .prepare(`DELETE FROM "invitation" WHERE "organizationId" = ?1 AND "email" = ?2 AND "status" = 'pending'`)
    .bind(ctx.orgId, input.email)
    .run();
  await authDb
    .prepare(
      `INSERT INTO "invitation" ("id","organizationId","email","role","status","expiresAt","createdAt","inviterId")
       VALUES (?1,?2,?3,?4,'pending',?5,?6,?7)`,
    )
    .bind(
      crypto.randomUUID().replaceAll("-", ""),
      ctx.orgId,
      input.email,
      input.role,
      new Date(now.getTime() + INVITATION_DAYS * 86_400_000).toISOString(),
      now.toISOString(),
      ctx.userId,
    )
    .run();
  return { email: input.email, role: input.role, status: "invited" as const };
}

export const removeInput = z.object({
  email: z.string().trim().toLowerCase().email().max(254).describe("The email address of the member to remove, as shown by list_company_members"),
});
export const removeOutput = z.object({ email: z.string(), removed: z.literal(true) });

export async function removeMember(authDb: D1Database, ctx: TenantContext, input: z.infer<typeof removeInput>) {
  // Look the person up INSIDE this company: the same answer whether the email belongs to nobody, or to someone in another company.
  const target = await authDb
    .prepare(
      `SELECT m."userId" AS userId, m."role" AS role FROM "member" m JOIN "user" u ON u."id" = m."userId"
       WHERE m."organizationId" = ?1 AND u."email" = ?2`,
    )
    .bind(ctx.orgId, input.email)
    .first<{ userId: string; role: string }>();
  if (!target) throw new UserError(`There is no member ${input.email} in this company. Call list_company_members to see who is in it.`);
  const userId = assertSafeId("user id", target.userId);
  if (toRole(target.role) === "admin") {
    const members = await authDb.prepare(`SELECT "role" FROM "member" WHERE "organizationId" = ?1`).bind(ctx.orgId).all<{ role: string }>();
    if (members.results.filter((m) => toRole(m.role) === "admin").length <= 1) {
      throw new UserError("A company needs at least one admin, so the last admin cannot be removed. Make someone else an admin first.");
    }
  }
  await authDb.prepare(`DELETE FROM "member" WHERE "organizationId" = ?1 AND "userId" = ?2`).bind(ctx.orgId, userId).run();
  // Their tokens still exist, but every request checks membership, so the next call they make is refused.
  return { email: input.email, removed: true as const };
}
