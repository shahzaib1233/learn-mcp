// Secrets set with `wrangler secret put` (or in .dev.vars) are not in wrangler.jsonc, so
// `wrangler types` cannot always see them. Declaring them here keeps typecheck working on a fresh clone.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** The Neon connection string. */
    NEON_URL: string;
  }
}
