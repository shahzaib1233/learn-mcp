import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";

// Create Better Auth's tables in the test database before the tests run.
await applyD1Migrations(env.AUTH_DB, (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS);
