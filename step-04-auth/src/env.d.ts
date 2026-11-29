// A secret set with `wrangler secret put` (or in .dev.vars) is not in wrangler.jsonc,
// so `wrangler types` cannot always see it. Declaring it here keeps typecheck working on a fresh clone.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
  }
}
