import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { forTenant, type DbConfig } from "./db";
import { SHARED_SKILLS } from "./generated/skills";
import { getPlaybook, renderPlaybookSkill } from "./playbook";

// ---------------------------------------------------------------------------
// Skills over MCP: the server hands the model packaged know-how as well as tools.
//
//   monthly-sales-review   the same for every company. Its files come from skills/ in this project, packed at build time.
//   company-playbook       built for the CALLER'S company from its playbook in Neon, and only listed once that company
//                          has written one. It is rendered per request, from the verified company, never from input.
//
// A client lists the skills (skills/list), reads one (skills/get) and its files (resources/read), and asks the user to
// approve a skill before using it. Every file has a digest, so when a skill's text changes the client notices and asks again.
// Everything is cached PRIVATE (per person), because the list differs from company to company.
// ---------------------------------------------------------------------------

const BASE_URI = "skill://stockroom/";
const SHARED = "monthly-sales-review";
const PLAYBOOK = "company-playbook";

export interface SkillsContext {
  db: DbConfig;
  /** The caller's company, from the verified token. */
  orgId: string;
}

export function createSkillsExtension({ db, orgId }: SkillsContext): SkillsExtension {
  // Built once per request, and only when a client asks for a skill.
  let cached: Promise<Map<string, { skill: Skill; files: Record<string, string> }>> | undefined;

  async function catalog() {
    cached ??= (async () => {
      const found = new Map<string, { skill: Skill; files: Record<string, string> }>();
      const shared = SHARED_SKILLS[SHARED];
      if (!shared) throw new Error(`The shared skill ${SHARED} was not built. Run npm run build:skills.`);
      found.set(SHARED, { skill: await skillEntry(SHARED, shared, { baseUri: BASE_URI }), files: shared });

      // The company's own playbook, read inside the usual tenant transaction (row-level security applies).
      const playbook = await forTenant(db, orgId, {}, (q) => getPlaybook(q, orgId));
      if (playbook.configured) {
        const files = renderPlaybookSkill(playbook);
        found.set(PLAYBOOK, { skill: await skillEntry(PLAYBOOK, files, { baseUri: BASE_URI }), files });
      }
      return found;
    })();
    return cached;
  }

  /** Which skill and file a ui address names, or undefined when it is not one of ours. */
  function locate(uri: string): { name: string; path: string } | undefined {
    if (!uri.startsWith(BASE_URI)) return undefined;
    const rest = uri.slice(BASE_URI.length);
    const slash = rest.indexOf("/");
    if (slash <= 0) return undefined;
    const path = rest.slice(slash + 1);
    // No way out of the skill's folder.
    if (!path || path.split("/").some((part) => part === "" || part === "." || part === "..")) return undefined;
    return { name: rest.slice(0, slash), path };
  }

  const source: SkillSource = {
    async list() {
      return { skills: [...(await catalog()).values()].map((entry) => entry.skill) };
    },
    async get(uri) {
      const place = locate(uri);
      if (!place || place.path !== "SKILL.md") return undefined;
      return (await catalog()).get(place.name)?.skill;
    },
    async read(uri) {
      const place = locate(uri);
      if (!place) return undefined;
      const text = (await catalog()).get(place.name)?.files[place.path];
      return text === undefined ? undefined : { text, mimeType: place.path.endsWith(".md") ? "text/markdown" : "text/plain" };
    },
  };

  return new SkillsExtension({
    source,
    baseUri: BASE_URI,
    // Per person: the list differs between companies, so no shared cache may hold it. (Time to live 0: always ask again.)
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
}
