// Applies the numbered migrations to EVERY tenant database: the shared one and each dedicated one.
//
//   npm run migrate:all                   -> schema step_11 in every database
//   npm run migrate:all -- --test         -> schema step_11_test in the test databases
//
// A dedicated database for an enterprise company must always have exactly the same tables as the shared
// one, or a tool that works for one company would fail for another. So there is one list of databases and
// one command; adding a dedicated database means adding a line here.

import { migrate, readDevVar } from "./migrate.ts";

const test = process.argv.includes("--test");
const schema = test ? "step_11_test" : "step_11";
const databases = test
  ? [
      { name: "shared", url: readDevVar("NEON_URL") },
      { name: "enterprise (test)", url: readDevVar("NEON_ENTERPRISE_TEST_URL") },
    ]
  : [
      { name: "shared", url: readDevVar("NEON_URL") },
      { name: "enterprise", url: readDevVar("NEON_ENTERPRISE_URL") },
    ];

let failed = false;
for (const { name, url } of databases) {
  if (!url) {
    console.error(`${name}: no connection string in .dev.vars`);
    failed = true;
    continue;
  }
  try {
    const applied = await migrate({ connectionString: url, schema, log: (line) => console.log(`${name.padEnd(18)} ${line}`) });
    console.log(`${name.padEnd(18)} ${applied.length ? `${applied.length} migration(s) applied` : "up to date"}`);
  } catch (error) {
    console.error(`${name}: ${(error as Error).message}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
