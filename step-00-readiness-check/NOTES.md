# Step 00 notes: readiness check

## Tool versions

Checked on 2026-11-29 (Windows 11, PowerShell):

| Tool | Version |
| --- | --- |
| `node` | v24.21.0 (needs 24 or later) |
| `npm` | 11.19.0 |
| `git` | 2.56.0.windows.2 |
| `npx wrangler` | 4.169.0 |

The bootcamp's skills are available in `.claude/skills/`: `build-mcp-app`, `build-mcp-server` and `build-mcpb`.

## Results

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Passed. My fork (`shahzaib1233/learn-mcp`) is cloned and `origin` points to it. The `step-00: readiness check` commit and the `step-00-done` tag exist, and `main` is in sync with `origin/main`. | Nothing needed |
| 2. The terminal | Yes. All four version commands print a version. A variable set with `$env:STOCKROOM_ENV` lives only in that PowerShell process, so a new window starts without it. | Nothing needed |
| 3. Reading TypeScript | Yes. `quantity: 2.5` fails the Zod `.int()` rule, so it returns the "sku and a positive whole quantity are required" message. `await` waits for the `fetch` promise. A 404 returns `Stock service answered 404`. | Nothing needed |
| 4. HTTP, JSON and APIs | Yes. `curl.exe -i` on the GitHub API gave `200 OK`, `application/json` and `"default_branch": "main"`. A missing repo gives 404. A `Bearer` header carries a token that proves who is calling. | Nothing needed |
| 5. SQL basics | Yes. The query returns `Karachi Foods \| 500`, and `orders.customer_id` is the foreign key to `customers.id`. | Nothing needed |
| 6. Keeping secrets safe | Yes. `.gitignore` ignores `.dev.vars` and `.dev.vars.*` (it keeps `.dev.vars.example`). Locally the Worker reads `.dev.vars`, and in production it uses `wrangler secret put NEON_URL`. After a leak I rotate the key first. | Nothing needed |
| 7. Working with Claude in a Claude project | Passed. I took the test with the Claude Code CLI run directly in the repo root, with `CLAUDE.md`, `AGENTS.md` and the skills in `.claude/skills/` loaded. | Nothing needed |

## Open items before Step 01

- [x] Commit, tag `step-00-done` and push in GitHub Desktop (check 1)
- [x] Take check 7's test (done with the Claude Code CLI in the repo root)
- [ ] Commit this updated file and push it in GitHub Desktop
