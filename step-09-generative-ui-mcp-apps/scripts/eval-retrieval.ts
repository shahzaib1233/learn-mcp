// Measures retrieval quality on evals/retrieval.json.
//
//   npm run eval:retrieval                    -> the REAL model (bge-m3 on Workers AI), against schema step_09
//   npm run eval:retrieval -- --embedder test -> the deterministic test embedder, against the test schema (CI does this)
//
// Prints each question and a summary, and exits with an error if found-in-top-three or correct abstentions
// fall below evals/baseline.json. Add --write-baseline to record what this run scored as the new baseline.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createEmbedder, testEmbedder, type Embedder } from "../src/embed.ts";
import { compareToBaseline, runRetrievalEval, type Baseline, type EvalQuestion } from "./eval-lib.ts";
import { readDevVar } from "./migrate.ts";
import { restAi } from "./rest-ai.ts";

const useTest = process.argv.includes("--embedder") && process.argv[process.argv.indexOf("--embedder") + 1] === "test";
const schema = useTest ? "step_09_test" : "step_09";
const appUrl = readDevVar("APP_DATABASE_URL");
if (!appUrl) throw new Error("APP_DATABASE_URL is not set (see .dev.vars.example).");

const file = (name: string) => fileURLToPath(new URL(`../evals/${name}`, import.meta.url).href);
const questions = (JSON.parse(readFileSync(file("retrieval.json"), "utf8")) as { questions: EvalQuestion[] }).questions;
const baselines = JSON.parse(readFileSync(file("baseline.json"), "utf8")) as Record<string, Baseline>;

let embedder: Embedder;
if (useTest) {
  embedder = testEmbedder();
} else {
  embedder = createEmbedder({ AI: restAi() });
}

{
  const report = await runRetrievalEval({ connectionString: appUrl, schema }, embedder, questions);
  for (const row of report.rows) {
    console.log(`${row.ok ? "ok  " : "FAIL"} [${row.company.padEnd(8)}] ${row.question.slice(0, 62).padEnd(62)} expected ${row.expected.padEnd(16)} got ${row.got.padEnd(40)} top similarity ${row.similarity}`);
  }
  console.log(`\nEmbedder: ${embedder.name}   threshold: policy ${embedder.threshold.policy}`);
  console.log(`Found in the top three: ${report.foundInTopThree} of ${report.answerable}`);
  console.log(`Correct abstentions:    ${report.abstainedCorrectly} of ${report.abstainExpected}`);

  if (process.argv.includes("--write-baseline")) {
    baselines[embedder.name] = { foundInTopThree: report.foundInTopThree, abstainedCorrectly: report.abstainedCorrectly };
    writeFileSync(file("baseline.json"), JSON.stringify(baselines, null, 2) + "\n");
    console.log(`Baseline for ${embedder.name} written.`);
  } else {
    const baseline = baselines[embedder.name];
    if (!baseline) throw new Error(`No baseline for ${embedder.name} in evals/baseline.json (run once with --write-baseline).`);
    const problems = compareToBaseline(report, baseline);
    if (problems.length) {
      console.error(`\nRetrieval got worse than the baseline:\n- ${problems.join("\n- ")}`);
      process.exitCode = 1;
    } else {
      console.log("Not below the baseline.");
    }
  }
}
