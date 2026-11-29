import { readD1Migrations, cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { readDevVar } from "./scripts/migrate";

// Runs the tests inside the real Workers runtime (workerd), using our wrangler config,
// with a throwaway local D1 database for auth and a separate TEST schema in Neon.
export default defineConfig(async () => {
  // Read in Node, then handed to the test Worker, which applies them to its empty D1 database.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            // The tests talk to the Worker as http://localhost, so the OAuth issuer must match.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "test-only-secret-0123456789-0123456789-0123456789",
            NEON_URL: readDevVar("NEON_URL") ?? "",
            DB_SCHEMA: "step_05_test",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      testTimeout: 60_000,
      hookTimeout: 60_000,
    },
  };
});
