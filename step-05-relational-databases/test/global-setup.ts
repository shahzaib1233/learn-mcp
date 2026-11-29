import { migrate, readDevVar } from "../scripts/migrate";

// Runs once, in Node, before the tests: bring the TEST schema in Neon up to date.
// The tests use their own schema (step_05_test) so they never touch the data the live Worker uses.
export default async function setup() {
  const connectionString = readDevVar("NEON_URL");
  if (!connectionString) throw new Error("The tests need NEON_URL (in .dev.vars) to reach a bootcamp-only Neon database.");
  await migrate({ connectionString, schema: "step_05_test" });
}
