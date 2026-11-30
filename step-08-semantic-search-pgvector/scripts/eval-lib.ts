import { forTenant, type DbConfig } from "../src/db.ts";
import type { Embedder } from "../src/embed.ts";
import { searchPolicy } from "../src/policy.ts";

// Measuring retrieval: for each question, does search_sales_policy put the expected rule in its top three, and
// does it abstain when the policies do not cover the question? No node: imports here, so the same code runs in
// the tests (inside the Workers runtime) and in the command-line script.

/** The two sample companies the question set is about. */
export const COMPANY_ORG = { standard: "stockroom-demo", strict: "stockroom-demo-strict" } as const;

export interface EvalQuestion {
  company: keyof typeof COMPANY_ORG;
  question: string;
  expect: "abstain" | { document: string; line: number };
}

export interface EvalRow {
  company: string;
  question: string;
  expected: string;
  got: string;
  similarity: number;
  ok: boolean;
}

export interface EvalReport {
  answerable: number;
  foundInTopThree: number;
  abstainExpected: number;
  abstainedCorrectly: number;
  rows: EvalRow[];
}

export async function runRetrievalEval(config: DbConfig, embedder: Embedder, questions: EvalQuestion[]): Promise<EvalReport> {
  const rows: EvalRow[] = [];
  for (const company of Object.keys(COMPANY_ORG) as (keyof typeof COMPANY_ORG)[]) {
    const orgId = COMPANY_ORG[company];
    // One connection per company, as that company (the sample companies' rows are visible to themselves).
    await forTenant(config, orgId, { seed: false }, async (db) => {
      for (const q of questions.filter((x) => x.company === company)) {
        const result = await searchPolicy(db, embedder, orgId, { question: q.question });
        const top = result.passages[0];
        const found = result.passages.some((p) => q.expect !== "abstain" && p.document === q.expect.document && p.line === q.expect.line);
        rows.push({
          company,
          question: q.question,
          expected: q.expect === "abstain" ? "abstain" : `${q.expect.document} #${q.expect.line}`,
          got: result.abstained ? "abstained" : result.passages.map((p) => `${p.document} #${p.line}`).join(", "),
          similarity: result.closestSimilarity,
          ok: q.expect === "abstain" ? result.abstained : found,
        });
      }
    });
  }
  const answerable = questions.filter((q) => q.expect !== "abstain");
  const abstain = questions.filter((q) => q.expect === "abstain");
  return {
    answerable: answerable.length,
    foundInTopThree: rows.filter((r) => r.expected !== "abstain" && r.ok).length,
    abstainExpected: abstain.length,
    abstainedCorrectly: rows.filter((r) => r.expected === "abstain" && r.ok).length,
    rows,
  };
}

/** The numbers the question set must not fall below, per embedder (evals/baseline.json). */
export interface Baseline {
  foundInTopThree: number;
  abstainedCorrectly: number;
}

export function compareToBaseline(report: EvalReport, baseline: Baseline): string[] {
  const problems: string[] = [];
  if (report.foundInTopThree < baseline.foundInTopThree) problems.push(`found in top three: ${report.foundInTopThree} of ${report.answerable}, baseline ${baseline.foundInTopThree}`);
  if (report.abstainedCorrectly < baseline.abstainedCorrectly) problems.push(`correct abstentions: ${report.abstainedCorrectly} of ${report.abstainExpected}, baseline ${baseline.abstainedCorrectly}`);
  return problems;
}
