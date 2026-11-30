import { z } from "zod";
import { UserError, type Db } from "./db";
import { toVectorLiteral, type Embedder } from "./embed";

// ---------------------------------------------------------------------------
// Search by meaning: sales policies (cite the document and line, or abstain) and products.
//
// Every query is for ONE company (the first parameter) and runs inside forTenant(), so row-level security
// applies to the passages and their vectors exactly as it does to orders. There is no separate vector database.
// Distance: "<=>" is cosine distance, so similarity = 1 - distance.
// ---------------------------------------------------------------------------

const TOP = 3;

// --- search_sales_policy ---------------------------------------------------------------------------------

export const searchPolicyInput = z.object({
  question: z.string().trim().min(3).max(500).describe("The question, in the user's own words, e.g. 'how much discount can a rep give?'"),
});

export const passageSchema = z.object({
  document: z.string(),
  title: z.string(),
  line: z.number(),
  text: z.string(),
  similarity: z.number(),
});

export const searchPolicyOutput = z.object({
  abstained: z.boolean(),
  passages: z.array(passageSchema),
  closestSimilarity: z.number().describe("How similar the single closest passage was, even if it was not close enough to use"),
  message: z.string(),
});

export async function searchPolicy(db: Db, embedder: Embedder, orgId: string, input: z.infer<typeof searchPolicyInput>) {
  const [vector] = await embedder.embed([input.question]);
  const rows = await db.query<{ document_id: string; title: string; line: number; content: string; similarity: number }>(
    `SELECT p.document_id, d.title, p.line, p.content, (1 - (p.embedding <=> $2::vector))::float8 AS similarity
     FROM policy_passages p JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1
     ORDER BY p.embedding <=> $2::vector
     LIMIT ${TOP}`,
    [orgId, toVectorLiteral(vector!)],
  );
  const passages = rows
    .filter((row) => row.similarity >= embedder.threshold.policy)
    .map((row) => ({ document: row.document_id, title: row.title, line: row.line, text: row.content, similarity: Math.round(row.similarity * 1000) / 1000 }));
  const closestSimilarity = Math.round((rows[0]?.similarity ?? 0) * 1000) / 1000;
  if (passages.length === 0) {
    return {
      abstained: true,
      passages: [],
      closestSimilarity,
      message: "No policy passage is close enough to this question. Tell the user the sales policies do not cover it, and do not guess an answer. They can ask a sales manager.",
    };
  }
  return { abstained: false, passages, closestSimilarity, message: "Answer only from these passages, and cite the document and line you used." };
}

// --- find_products -----------------------------------------------------------------------------------------

export const findProductsInput = z.object({
  query: z.string().trim().min(3).max(200).describe("What the customer needs, in plain words, e.g. 'something to clean the kitchen floor'"),
  limit: z.number().int().min(1).max(10).default(5).describe("Most products to return (1 to 10)"),
});

export const findProductsOutput = z.object({
  products: z.array(z.object({ productId: z.number(), name: z.string(), category: z.string(), price: z.number(), description: z.string(), similarity: z.number() })),
  message: z.string(),
});

export async function findProducts(db: Db, embedder: Embedder, orgId: string, input: z.infer<typeof findProductsInput>) {
  const [vector] = await embedder.embed([input.query]);
  const rows = await db.query<{ product_id: number; name: string; category: string; list_price: number; description: string; similarity: number }>(
    `SELECT p.product_id, p.name, c.name AS category, p.list_price::float8 AS list_price, p.description,
            (1 - (p.embedding <=> $2::vector))::float8 AS similarity
     FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.embedding IS NOT NULL
     ORDER BY p.embedding <=> $2::vector
     LIMIT $3`,
    [orgId, toVectorLiteral(vector!), input.limit],
  );
  const products = rows
    .filter((row) => row.similarity >= embedder.threshold.product)
    .map((row) => ({
      productId: row.product_id,
      name: row.name,
      category: row.category,
      price: row.list_price,
      description: row.description,
      similarity: Math.round(row.similarity * 1000) / 1000,
    }));
  return {
    products,
    message: products.length
      ? "These products are the closest in meaning to the request. Name them with their productId when you recommend one."
      : "No product is close enough in meaning. Tell the user nothing in the catalogue matches, and offer to search with other words.",
  };
}

// --- add_policy_document (admin) ---------------------------------------------------------------------------

export const addPolicyInput = z.object({
  documentId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use lowercase letters, digits and hyphens, e.g. 'discounts' or 'credit-terms' (at most 40 characters)")
    .describe("A short id for the document, e.g. 'discounts'. Using an existing id REPLACES that document."),
  title: z.string().trim().min(1).max(100).describe("The document's title, e.g. 'Discount policy'"),
  text: z
    .string()
    .trim()
    .min(5)
    .max(8000)
    .describe("The rules, ONE PER LINE, each starting with a number and a full stop, e.g.\n1. Reps may give up to 5% off.\n2. Anything more needs approval."),
});

export const addPolicyOutput = z.object({ documentId: z.string(), title: z.string(), rules: z.number(), replaced: z.boolean() });

const MAX_RULES = 50;
const MAX_RULE_LENGTH = 600;

/** Split a document into rules: one per numbered line ("1. ...", "2) ..."). */
export function splitRules(text: string): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const rules = lines.map((line) => /^\d{1,3}[.)]\s+(.+)$/.exec(line)?.[1]?.trim()).filter((rule): rule is string => Boolean(rule));
  if (rules.length === 0) {
    throw new UserError("I found no numbered rules. Put each rule on its own line, starting with a number and a full stop, like '1. Reps may give up to 5% off.'");
  }
  if (rules.length !== lines.length) {
    throw new UserError(`${lines.length - rules.length} line(s) do not start with a number. Every line must be one numbered rule, so each rule can be found and cited on its own.`);
  }
  if (rules.length > MAX_RULES) throw new UserError(`That document has ${rules.length} rules; the most allowed is ${MAX_RULES}. Split it into several documents.`);
  const tooLong = rules.findIndex((rule) => rule.length > MAX_RULE_LENGTH);
  if (tooLong >= 0) throw new UserError(`Rule ${tooLong + 1} is longer than ${MAX_RULE_LENGTH} characters. Shorten it or split it into two rules.`);
  return rules;
}

/** Embed first (a network call), THEN write everything in one transaction: the caller runs this inside forTenant({ write: true }). */
export async function addPolicyDocument(
  db: Db,
  orgId: string,
  input: z.infer<typeof addPolicyInput>,
  vectors: number[][],
  rules: string[],
) {
  const existing = await db.query(`SELECT 1 FROM policy_documents WHERE org_id = $1 AND document_id = $2`, [orgId, input.documentId]);
  // Replace the previous version: its passages go first (they point at the document), then the document.
  await db.query(`DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`, [orgId, input.documentId]);
  await db.query(`DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2`, [orgId, input.documentId]);
  await db.query(`INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)`, [orgId, input.documentId, input.title]);
  for (const [index, rule] of rules.entries()) {
    await db.query(
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, input.documentId, index + 1, rule, toVectorLiteral(vectors[index]!)],
    );
  }
  return { documentId: input.documentId, title: input.title, rules: rules.length, replaced: existing.length > 0 };
}
