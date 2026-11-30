import { describe, expect, it } from "vitest";
import { assertVectors, createEmbedder, EMBEDDING_DIMENSIONS, testEmbedder, tokens, toVectorLiteral, workersAiEmbedder } from "../src/embed";

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

describe("the test embedder", () => {
  const embedder = testEmbedder();

  it("makes 1,024 numbers per text, scaled to length 1", async () => {
    const [v] = await embedder.embed(["Reps may give a discount of up to 10%."]);
    expect(v).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(Math.sqrt(v!.reduce((s, x) => s + x * x, 0))).toBeCloseTo(1, 6);
  });

  it("gives the same numbers for the same text, every time (so tests and CI are repeatable)", async () => {
    const [a] = await embedder.embed(["late fee on an unpaid invoice"]);
    const [b] = await embedder.embed(["late fee on an unpaid invoice"]);
    expect(a).toEqual(b);
  });

  it("puts texts that share words closer together than texts that do not", async () => {
    const [q, near, far] = await embedder.embed(["discount limit for reps", "Reps may give a discount of up to 10%.", "Opened products can be returned within 14 days."]);
    expect(dot(q!, near!)).toBeGreaterThan(dot(q!, far!));
  });

  it("copes with empty and odd text", async () => {
    const vectors = await embedder.embed(["", "   ", "!!!", "日本語"]);
    for (const v of vectors) expect(v).toHaveLength(EMBEDDING_DIMENSIONS);
  });

  it("trims plurals so 'returns' matches 'return'", () => {
    expect(tokens("Returns policy")).toEqual(tokens("return policy"));
  });
});

describe("assertVectors: fail loudly on a vector of the wrong size", () => {
  const good = new Array(EMBEDDING_DIMENSIONS).fill(0.1);

  it("accepts exactly the right shape", () => {
    expect(assertVectors([good, good], 2)).toHaveLength(2);
  });

  it("refuses the wrong count, the wrong size, and numbers that are not numbers", () => {
    expect(() => assertVectors([good], 2)).toThrow(/1 vectors for 2 texts/);
    expect(() => assertVectors([good.slice(0, 768)], 1)).toThrow(/wrong size/);
    expect(() => assertVectors([[...good.slice(1), Number.NaN]], 1)).toThrow(/wrong size/);
    expect(() => assertVectors(undefined, 1)).toThrow();
    expect(() => assertVectors("nope", 1)).toThrow();
  });
});

describe("the real embedder (with a stand-in for the AI binding)", () => {
  it("calls the bge-m3 model in batches and checks every vector", async () => {
    const calls: { model: string; count: number }[] = [];
    const ai = {
      run: async (model: string, input: { text: string[] }) => {
        calls.push({ model, count: input.text.length });
        return { data: input.text.map(() => new Array(EMBEDDING_DIMENSIONS).fill(0.5)) };
      },
    };
    const vectors = await workersAiEmbedder(ai as never).embed(Array.from({ length: 120 }, (_, i) => `text ${i}`));
    expect(vectors).toHaveLength(120);
    expect(calls.map((c) => c.model)).toEqual(["@cf/baai/bge-m3", "@cf/baai/bge-m3", "@cf/baai/bge-m3"]);
    expect(calls.map((c) => c.count)).toEqual([50, 50, 20]);
  });

  it("fails loudly if the model answers with the wrong size", async () => {
    const ai = { run: async () => ({ data: [new Array(768).fill(0)] }) };
    await expect(workersAiEmbedder(ai as never).embed(["x"])).rejects.toThrow(/wrong size/);
  });
});

describe("createEmbedder", () => {
  it("uses the test embedder when EMBEDDER=test, and needs an AI binding otherwise", () => {
    expect(createEmbedder({ EMBEDDER: "test" }).name).toBe("test");
    expect(() => createEmbedder({})).toThrow(/No AI binding/);
    expect(createEmbedder({ AI: { run: async () => ({}) } as never }).name).toBe("bge-m3");
  });
});

describe("toVectorLiteral", () => {
  it("writes a Postgres vector", () => {
    expect(toVectorLiteral([0.5, -1, 0.1234567891])).toBe("[0.5,-1,0.1234568]");
  });
});
