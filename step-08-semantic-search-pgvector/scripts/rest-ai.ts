// Reaches Workers AI from your computer, for the scripts that load and measure embeddings, using the
// REST API and the token Wrangler already holds from `npx wrangler login`. (The Worker itself uses the AI binding.)
// It returns an object shaped like the AI binding, so src/embed.ts works unchanged.

import { execSync } from "node:child_process";
import { readDevVar } from "./migrate.ts";

export function restAi(): Pick<Ai, "run"> {
  const accountId = readDevVar("CLOUDFLARE_ACCOUNT_ID");
  if (!accountId) throw new Error("Put CLOUDFLARE_ACCOUNT_ID in .dev.vars (it is the id shown by `npx wrangler whoami`).");
  const token = execSync("npx wrangler auth token", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(/\r?\n/).pop()!;
  return {
    async run(model: string, input: unknown) {
      const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      const body = (await response.json()) as { success?: boolean; result?: unknown; errors?: { message: string }[] };
      if (!response.ok || body.success === false) throw new Error(`Workers AI said: ${body.errors?.map((e) => e.message).join("; ") ?? response.status}`);
      return body.result;
    },
  } as Pick<Ai, "run">;
}
