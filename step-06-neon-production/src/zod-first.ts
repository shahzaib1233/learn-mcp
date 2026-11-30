// Deployment workaround: this file must be the FIRST import in src/index.ts.
//
// Wrangler bundles the Worker with esbuild. Because Better Auth loads some modules
// lazily, esbuild also wraps Zod (used by Better Auth and by the MCP SDK) in a lazy
// initialiser. The MCP SDK then runs `z.lazy(...)` while it loads, before Zod has
// finished initialising, and the Worker fails to start with "ZodLazy is not a
// constructor" (Cloudflare API error 10021). The tests do not see this, because they
// do not bundle. Using Zod here, first, makes esbuild initialise it before anything else.
import { z } from "zod";

export const zodIsReady = z.string().safeParse("ok").success;
