// Gives the stockroom_app role a login and a random password, once, and writes its connection
// string into .dev.vars as APP_DATABASE_URL (the direct, non-pooled Neon host, which is what
// Hyperdrive needs). Run it after `npm run migrate` (the migration creates the role without a login).
//
//   npm run create-role
//
// It does nothing if APP_DATABASE_URL is already in .dev.vars. To rotate the password, delete that line
// and run it again (then update the Hyperdrive config with the new string).

import { appendFileSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { readDevVar } from "./migrate.ts";

const owner = readDevVar("NEON_URL");
if (!owner) throw new Error("NEON_URL is not set (put it in .dev.vars).");
if (readDevVar("APP_DATABASE_URL")) {
  console.log("APP_DATABASE_URL is already set in .dev.vars; nothing to do.");
  process.exit(0);
}

const password = randomBytes(24).toString("base64url");
const client = new pg.Client({ connectionString: owner });
await client.connect();
try {
  const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app'");
  if (!role.rowCount) throw new Error("Run `npm run migrate` first: it creates the stockroom_app role.");
  // The password is a random base64url string, so it is safe to put inside the statement.
  await client.query(`ALTER ROLE stockroom_app LOGIN PASSWORD '${password}'`);
} finally {
  await client.end();
}

// Same database, but the app role, and the direct host (Hyperdrive does its own pooling).
const url = new URL(owner);
url.username = "stockroom_app";
url.password = password;
url.hostname = url.hostname.replace("-pooler", "");
url.search = "?sslmode=require";
const text = readFileSync(".dev.vars", "utf8");
appendFileSync(".dev.vars", `${text.endsWith("\n") ? "" : "\n"}APP_DATABASE_URL=${url.toString()}\n`);
console.log("Created a login for stockroom_app and saved APP_DATABASE_URL in .dev.vars.");
