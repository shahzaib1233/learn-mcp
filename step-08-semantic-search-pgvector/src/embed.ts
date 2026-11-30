// Turning text into numbers that capture its meaning.
//
// An EMBEDDING is a list of numbers (here 1,024 of them) made by a model from a piece of text. Texts that
// mean similar things get lists that point in similar directions, which we measure with COSINE similarity
// (1 means the same direction, 0 means unrelated). Search by meaning is then: embed the question, and find the
// passages whose lists are most similar.
//
// The question and the passages MUST be embedded by the same model. Each model has its own "map" of meaning,
// so numbers from two different models cannot be compared, even though both are lists of numbers. That is
// also why changing the model means re-embedding everything.

export const EMBEDDING_DIMENSIONS = 1024;
export const REAL_MODEL = "@cf/baai/bge-m3";

export interface Embedder {
  /** "bge-m3" (the real model on Workers AI) or "test" (the deterministic stand-in for tests and CI). */
  readonly name: "bge-m3" | "test";
  embed(texts: string[]): Promise<number[][]>;
  /** The smallest cosine similarity at which a result counts as an answer. Below it, we abstain. */
  readonly threshold: { policy: number; product: number };
}

// The most texts sent to the model in one call.
const BATCH = 50;

/** Check that every vector has exactly 1,024 numbers, all finite. A model change or an API change would otherwise corrupt the table silently. */
export function assertVectors(vectors: unknown, expectedCount: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new Error(`The embedding model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expectedCount} texts.`);
  }
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || !vector.every((n) => Number.isFinite(n))) {
      throw new Error(`The embedding model returned a vector of the wrong size (expected ${EMBEDDING_DIMENSIONS} numbers).`);
    }
  }
  return vectors as number[][];
}

// ---- the real model: bge-m3 on Workers AI --------------------------------------------------------------------

export function workersAiEmbedder(ai: Pick<Ai, "run">): Embedder {
  return {
    name: "bge-m3",
    // Tuned with `npm run eval:retrieval -- --embedder real` (see NOTES.md).
    threshold: { policy: 0.55, product: 0.45 },
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH);
        const result = (await (ai as { run(model: string, input: unknown): Promise<unknown> }).run(REAL_MODEL, { text: batch })) as { data?: unknown };
        out.push(...assertVectors(result?.data, batch.length));
      }
      return out;
    },
  };
}

// ---- the test embedder: no network, same shape ------------------------------------------------------------------

const STOP_WORDS = new Set(
  "a an the is are was were be been of to in on at for and or but if it its this that these those do does did can could may might must should would will with without by from as so than then there their they them we our us you your i me my he she his her what which who whom how when where why not no any each".split(" "),
);

// A tiny fixed thesaurus, so the test double behaves a little like "meaning": words on the left count as the word on the right.
const SYNONYMS: Record<string, string> = {
  salesperson: "rep",
  seller: "rep",
  off: "discount",
  sign: "approv",
  ask: "approv",
  approval: "approv",
  send: "return",
  back: "return",
  refund: "return",
  late: "overdue",
  unpaid: "overdue",
};

/** Lowercase words, without punctuation or stop words, with a crude plural/-ing/-ed trim ("returns" and "return" match). */
export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+(?:[.,][0-9]+)?/g) ?? [])
    .map((word) => word.replace(/[.,]/g, ""))
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    .map((word) => word.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, (m, _a, offset) => (offset >= 3 ? "" : m)))
    .map((word) => SYNONYMS[word] ?? word);
}

function hash(text: string): number {
  // FNV-1a, 32 bit.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * A deterministic stand-in for the model: it counts words (and word pairs) into 1,024 buckets, with a sign
 * chosen by a second hash, then scales the vector to length 1. Texts that share words come out similar. It
 * knows nothing about meaning ("juice" and "drink" are unrelated to it), which is exactly why tests with it are
 * fast and repeatable, and why the real model is still measured separately.
 */
export function testEmbedder(): Embedder {
  return {
    name: "test",
    threshold: { policy: 0.15, product: 0.12 },
    async embed(texts) {
      return texts.map((text) => {
        const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
        const words = tokens(text);
        const grams = [...words, ...words.slice(1).map((w, i) => `${words[i]} ${w}`)];
        for (const gram of grams) {
          const h = hash(gram);
          vector[h % EMBEDDING_DIMENSIONS]! += hash(`sign:${gram}`) % 2 === 0 ? 1 : -1;
        }
        const length = Math.sqrt(vector.reduce((sum, n) => sum + n * n, 0)) || 1;
        return vector.map((n) => n / length);
      });
    },
  };
}

/** Which embedder to use: the test one when EMBEDDER=test (unit tests and CI), the real model otherwise. */
export function createEmbedder(env: { AI?: Pick<Ai, "run">; EMBEDDER?: string }): Embedder {
  if (env.EMBEDDER === "test") return testEmbedder();
  if (!env.AI) throw new Error("No AI binding: add one to wrangler.jsonc, or set EMBEDDER=test.");
  return workersAiEmbedder(env.AI);
}

/** A vector as Postgres text: [0.1,0.2,...]. Used with a ::vector cast in the SQL. */
export const toVectorLiteral = (vector: number[]) => `[${vector.map((n) => Number(n.toFixed(7))).join(",")}]`;
