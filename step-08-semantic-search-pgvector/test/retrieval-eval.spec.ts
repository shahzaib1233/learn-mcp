import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import baselines from "../evals/baseline.json";
import evalSet from "../evals/retrieval.json";
import { compareToBaseline, runRetrievalEval, type EvalQuestion } from "../scripts/eval-lib";
import { testEmbedder } from "../src/embed";

// The retrieval question set, run with the deterministic test embedder (no network) in CI.
// It fails if found-in-top-three or correct abstentions drop below evals/baseline.json.
// The REAL model is measured separately: `npm run eval:retrieval` (see NOTES.md).

const vars = env as unknown as Record<string, string>;
const questions = evalSet.questions as EvalQuestion[];

describe("retrieval question set", () => {
  it("has twelve questions, six per company, two of them unanswerable", () => {
    expect(questions).toHaveLength(12);
    expect(questions.filter((q) => q.company === "standard")).toHaveLength(6);
    expect(questions.filter((q) => q.company === "strict")).toHaveLength(6);
    expect(questions.filter((q) => q.expect === "abstain")).toHaveLength(2);
  });

  it("finds the expected rule in the top three, and abstains when it should (test embedder)", async () => {
    const report = await runRetrievalEval({ connectionString: vars.APP_DATABASE_URL!, schema: "step_08_test" }, testEmbedder(), questions);
    expect(report.rows.filter((r) => !r.ok).map((r) => `${r.question} -> ${r.got}`)).toEqual([]);
    expect(compareToBaseline(report, baselines.test)).toEqual([]);
    expect(report.foundInTopThree).toBe(10);
    expect(report.abstainedCorrectly).toBe(2);
  }, 120_000);

  it("notices when retrieval gets worse", () => {
    const worse = { answerable: 10, foundInTopThree: 8, abstainExpected: 2, abstainedCorrectly: 1, rows: [] };
    const problems = compareToBaseline(worse, baselines.test);
    expect(problems).toHaveLength(2);
    expect(problems.join(" ")).toMatch(/found in top three/);
    expect(problems.join(" ")).toMatch(/abstentions/);
  });

  it("has a recorded baseline for the real model too", () => {
    expect(baselines["bge-m3"]).toEqual({ foundInTopThree: 10, abstainedCorrectly: 2 });
  });

  it("gives the two sample companies different limits (so the question set tells them apart)", async () => {
    const report = await runRetrievalEval({ connectionString: vars.APP_DATABASE_URL!, schema: "step_08_test" }, testEmbedder(), [
      { company: "standard", question: "What is the biggest discount a rep can give without asking anyone?", expect: { document: "discounts", line: 1 } },
      { company: "strict", question: "What is the biggest discount a rep can give without asking anyone?", expect: { document: "discounts", line: 1 } },
    ]);
    expect(report.rows.every((r) => r.ok)).toBe(true);
  }, 120_000);
});
