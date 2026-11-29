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
| 1. Git and GitHub | Not yet. My fork (`shahzaib1233/learn-mcp`) is cloned and `origin` points to it. Still to do in GitHub Desktop: read the diff, commit `step-00: readiness check`, tag `step-00-done` and push. | Nothing yet |
| 2. The terminal | Yes. All four version commands print a version. A variable set with `$env:STOCKROOM_ENV` lives only in that PowerShell process, so a new window starts without it. | Nothing needed |
| 3. Reading TypeScript | Yes. `quantity: 2.5` fails the Zod `.int()` rule, so it returns the "sku and a positive whole quantity are required" message. `await` waits for the `fetch` promise. A 404 returns `Stock service answered 404`. | Nothing needed |
| 4. HTTP, JSON and APIs | Yes. `curl.exe -i` on the GitHub API gave `200 OK`, `application/json` and `"default_branch": "main"`. A missing repo gives 404. A `Bearer` header carries a token that proves who is calling. | Nothing needed |
| 5. SQL basics | Yes. The query returns `Karachi Foods \| 500`, and `orders.customer_id` is the foreign key to `customers.id`. | Nothing needed |
| 6. Keeping secrets safe | Yes. `.gitignore` ignores `.dev.vars` and `.dev.vars.*` (it keeps `.dev.vars.example`). Locally the Worker reads `.dev.vars`, and in production it uses `wrangler secret put NEON_URL`. After a leak I rotate the key first. | Nothing needed |
| 7. Working with Claude in a Claude project | Not yet. I am working in the Claude Code CLI from the repo root, with `CLAUDE.md` and `AGENTS.md` loaded. I have not set up a Claude project with my local folder, my GitHub fork and "never commit or push" instructions. | To read: 12.1, 12.3, 12.6, 12.8 and 16.1 of the book, plus the README's "How we work" steps 2 and 3 |

## Open items before Step 01

- [ ] Commit, tag `step-00-done` and push in GitHub Desktop (check 1)
- [ ] Set up the Claude project and take check 7's test, or take it in the Code tab of Claude Desktop (check 7)
- [ ] Update the rows for checks 1 and 7 in this file, then commit and push again
