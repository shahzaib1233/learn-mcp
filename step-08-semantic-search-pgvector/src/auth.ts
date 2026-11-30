import { oauthProvider } from "@better-auth/oauth-provider";
import { APIError } from "better-auth/api";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { hashPassword, verifyPassword } from "./password";

// ---------------------------------------------------------------------------
// Better Auth, configured as the OAuth server for this MCP server.
//
// Claude and ChatGPT never see a password. They send the person to /sign-in in
// a browser, the person signs in and picks a company, and the client gets a
// signed access token (a JWT) that names the company. /mcp only accepts such tokens.
//
// This file does not import anything from the Workers runtime, so the same
// config can also be read by the Better Auth CLI (scripts/auth-cli.ts), which
// generates the D1 migration.
// ---------------------------------------------------------------------------

export interface AuthConfig {
  /** The public origin of this Worker, e.g. https://learn-mcp-step-04.<you>.workers.dev */
  baseURL: string;
  /** Signs cookies and encrypts secrets. At least 32 random characters. Never committed. */
  secret: string;
  /** Turn off for tests, where there is no client IP address to count. */
  rateLimit?: boolean;
}

/** Where Better Auth's endpoints live. The OAuth issuer is baseURL + this path. */
export const AUTH_BASE_PATH = "/api/auth";

/** The MCP endpoint is the OAuth "resource": access tokens are issued for this URL only. */
export const mcpResourceUrl = (baseURL: string) => `${baseURL}/mcp`;

/** Roles inside a company. The person who creates a company is its admin. */
export const ROLES = ["member", "admin"] as const;

/**
 * The few things the hooks below need from the auth instance. Writing them out
 * (instead of using the instance's own type) lets the hooks call back into the
 * instance without TypeScript going round in circles.
 */
interface SelfAuth {
  api: {
    createOrganization(input: { body: { name: string; slug: string; userId: string } }): Promise<unknown>;
  };
  $context: Promise<{
    adapter: {
      findMany<T>(input: {
        model: string;
        where: { field: string; value: string }[];
        sortBy: { field: string; direction: "asc" | "desc" };
        limit: number;
      }): Promise<T[]>;
      create(input: { model: string; data: Record<string, unknown> }): Promise<unknown>;
      update(input: { model: string; where: { field: string; value: string }[]; update: Record<string, unknown> }): Promise<unknown>;
    };
  }>;
}

export function createAuth(database: BetterAuthOptions["database"], config: AuthConfig) {
  const resource = mcpResourceUrl(config.baseURL);
  // The finished instance, for the hooks that run later (after it exists).
  const self = (): SelfAuth => auth as unknown as SelfAuth;

  const auth = betterAuth({
    appName: "Stockroom Sales",
    baseURL: config.baseURL,
    basePath: AUTH_BASE_PATH,
    secret: config.secret,
    database,
    trustedOrigins: [config.baseURL],

    // Email and password keeps this step free of third-party sign-in accounts.
    // A client's own identity provider arrives later through the SSO plugin.
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      password: { hash: hashPassword, verify: verifyPassword },
    },

    // Counts live in D1, because every request may run on a different Worker copy.
    rateLimit: {
      enabled: config.rateLimit ?? true,
      storage: "database",
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": { window: 60, max: 8 },
        "/sign-up/email": { window: 60, max: 5 },
        "/oauth2/register": { window: 60, max: 30 },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    // The JWT plugin holds the signing keys. Its own /token route and set-auth-jwt
    // header are off: they would give browser sessions a token signed with the same
    // key as MCP access tokens.
    disabledPaths: ["/token"],
    plugins: [
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants) and roles. People cannot create companies through the
      // API; the server creates one for each new user (see the hook below).
      organization({ allowUserToCreateOrganization: false, creatorRole: "admin" }),

      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",

        // Access tokens are issued for this one resource: the /mcp URL.
        resources: [resource],
        resourceSeedScope: "process",
        // A client may only ask for tokens for /mcp, and gets it by default.
        clientRegistrationAllowedResources: [resource],
        clientRegistrationDefaultResources: [resource],

        // Claude and ChatGPT register themselves (RFC 7591, Dynamic Client Registration).
        // /oauth2/register is limited further in src/index.ts (redirect-URI allowlist).
        // PKCE is required for every client (the default).
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        scopes: ["openid", "profile", "email", "offline_access"],
        clientRegistrationAllowedScopes: ["openid", "profile", "email", "offline_access"],
        // Registered clients are not managed through the API by signed-in users.
        clientPrivileges: () => false,
        resourcePrivileges: () => false,

        // The person chooses which company to connect as, after signing in and before
        // consent. The choice is stored with the consent and written into the token.
        postLogin: {
          page: "/select-company",
          // Right after sign-in the request has no session cookie yet, so look the companies up by user id.
          shouldRedirect: async ({ user, isContinuation }): Promise<boolean> => {
            const companies = await companiesOf(self(), user.id);
            return !isContinuation && companies.length > 1;
          },
          consentReferenceId: async ({ user, session }): Promise<string | undefined> => {
            const companies = await companiesOf(self(), user.id);
            const chosen = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            // A company the person chose and still belongs to, or their only company.
            if (chosen && companies.includes(chosen)) return chosen;
            if (companies.length === 1) return companies[0];
            throw new APIError("BAD_REQUEST", { message: "Choose a company before connecting." });
          },
        },

        // The company comes from the consent the person gave, never from the client.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),
    ],

    databaseHooks: {
      user: {
        create: {
          // First sign-in: create the person's personal company, with them as its admin.
          after: async (user): Promise<void> => {
            await self().api.createOrganization({
              body: { name: `${user.name || "My"} company`, slug: `company-${user.id.toLowerCase()}`, userId: user.id },
            });
            await acceptInvitations(self(), user);
          },
        },
      },
    },
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * An admin can invite someone who has no account yet (the invite_member tool saves a pending invitation for
 * their email). When that person signs up, they join the companies that invited them.
 * This server does not verify email addresses yet, so whoever signs up with the invited address joins:
 * production use needs email verification first (see NOTES.md).
 */
async function acceptInvitations(auth: SelfAuth, user: { id: string; email: string }): Promise<void> {
  const { adapter } = await auth.$context;
  const pending = await adapter.findMany<{ id: string; organizationId: string; role: string | null; expiresAt: string | Date }>({
    model: "invitation",
    where: [
      { field: "email", value: user.email.toLowerCase() },
      { field: "status", value: "pending" },
    ],
    sortBy: { field: "createdAt", direction: "asc" },
    limit: 20,
  });
  for (const invitation of pending) {
    if (new Date(invitation.expiresAt).getTime() < Date.now()) continue;
    await adapter.create({
      model: "member",
      data: { organizationId: invitation.organizationId, userId: user.id, role: invitation.role ?? "member", createdAt: new Date() },
    });
    await adapter.update({ model: "invitation", where: [{ field: "id", value: invitation.id }], update: { status: "accepted" } });
  }
}

/** The ids of every company this user belongs to, oldest first. */
async function companiesOf(auth: SelfAuth, userId: string): Promise<string[]> {
  const { adapter } = await auth.$context;
  const rows = await adapter.findMany<{ organizationId: string }>({
    model: "member",
    where: [{ field: "userId", value: userId }],
    sortBy: { field: "createdAt", direction: "asc" },
    limit: 50,
  });
  return rows.map((row) => row.organizationId);
}
