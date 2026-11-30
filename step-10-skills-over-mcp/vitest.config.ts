import { readD1Migrations, cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { readDevVar } from "./scripts/migrate.ts";

// Runs the tests inside the real Workers runtime (workerd), using our wrangler config,
// with a throwaway local D1 database for auth and a separate TEST schema in Neon.
export default defineConfig(async () => {
  // Read in Node, then handed to the test Worker, which applies them to its empty D1 database.
  const migrations = await readD1Migrations("./migrations");
  // In tests, the HYPERDRIVE binding connects straight to Neon as the app role (no Hyperdrive in the middle).
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = readDevVar("APP_DATABASE_URL") ?? "";
  // ... and the dedicated (enterprise) Hyperdrive binding connects to a separate TEST database.
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = readDevVar("APP_ENTERPRISE_TEST_URL") ?? "";
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // The AI binding is only reachable over the network; the tests use the deterministic test embedder instead.
        remoteBindings: false,
        miniflare: {
          bindings: {
            // The tests talk to the Worker as http://localhost, so the OAuth issuer must match.
            BETTER_AUTH_URL: "http://localhost",
            BETTER_AUTH_SECRET: "test-only-secret-0123456789-0123456789-0123456789",
            DB_SCHEMA: "step_10_test",
            // Unit tests and CI use the deterministic test embedder: no network, same shape.
            EMBEDDER: "test",
            // The owner and app role connection strings, for the tests that set data up behind the server's back.
            OWNER_DATABASE_URL: readDevVar("NEON_URL") ?? "",
            APP_DATABASE_URL: readDevVar("APP_DATABASE_URL") ?? "",
            ENTERPRISE_OWNER_URL: readDevVar("NEON_ENTERPRISE_TEST_URL") ?? "",
            ENTERPRISE_APP_URL: readDevVar("APP_ENTERPRISE_TEST_URL") ?? "",
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      include: ["test/**/*.spec.ts", "tests/**/*.spec.ts"],
      // The widget tests run in a pretend browser (vitest.widgets.config.ts), not in the Workers runtime.
      exclude: ["test/widgets/**", "node_modules/**"],
      testTimeout: 180_000,
      hookTimeout: 180_000,
    },
  };
});
