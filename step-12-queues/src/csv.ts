import { UserError } from "./db";

// A small CSV reader (RFC 4180): commas, quoted fields that may hold commas, doubled quotes and line breaks.
// It reads text only; it never runs anything and never opens a file. Limits are checked before the text is parsed.

export const IMPORT_HEADER = ["customer_email", "product_name", "quantity", "order_date"] as const;
export const MAX_ROWS = 500;
export const MAX_BYTES = 60_000;
/** Rows per queue message. */
export const BATCH_SIZE = 50;

/** Split CSV text into rows of fields. A field that is only whitespace stays as it is; blank lines are skipped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let started = false; // whether the current row has any character at all
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    if (started || row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
    started = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") {
      quoted = true;
      started = true;
    } else if (ch === ",") {
      started = true;
      endField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      started = true;
      field += ch;
    }
  }
  if (quoted) throw new UserError("The CSV has a quote that is never closed. Check that every field starting with a double quote also ends with one.");
  if (started || field !== "" || row.length > 0) endRow();
  return rows;
}

export interface ParsedImport {
  /** Data rows, numbered from 1 (the first line after the header is row 1). */
  rows: { row: number; fields: string[] }[];
}

/** Check the size, the header and the number of rows, and return the data rows. Throws a UserError that says what to fix. */
export function readImportCsv(text: string): ParsedImport {
  // Characters, not bytes, are counted for the message; the byte size is what the limit is about.
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_BYTES) {
    throw new UserError(`The CSV is ${bytes} bytes; the most allowed is ${MAX_BYTES} (about ${MAX_ROWS} rows). Split it into several imports.`);
  }
  const clean = text.replace(/^﻿/, "");
  // A line holding only spaces is a blank line.
  const all = parseCsv(clean).filter((fields) => fields.some((f) => f.trim() !== ""));
  if (all.length === 0) throw new UserError(`The CSV is empty. It needs this header, then one order per line:\n${IMPORT_HEADER.join(",")}`);
  const header = all[0]!.map((h) => h.trim().toLowerCase());
  if (header.length !== IMPORT_HEADER.length || header.some((h, i) => h !== IMPORT_HEADER[i])) {
    throw new UserError(
      `The header must be exactly: ${IMPORT_HEADER.join(",")}\nI found: ${all[0]!.join(",").slice(0, 120)}\nEach line after it is one order with one product: the customer's email, the product's name, a quantity from 1 to 1000, and an optional date (YYYY-MM-DD).`,
    );
  }
  const data = all.slice(1);
  if (data.length === 0) throw new UserError("The CSV has a header but no orders. Add one line per order below the header.");
  if (data.length > MAX_ROWS) throw new UserError(`The CSV has ${data.length} orders; the most allowed is ${MAX_ROWS}. Split it into several imports.`);
  return { rows: data.map((fields, index) => ({ row: index + 1, fields })) };
}

/** A SHA-256 fingerprint (hex) of the CSV text with line endings made the same, so the same file always gives the same fingerprint. */
export async function fingerprint(text: string): Promise<string> {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").trim();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
