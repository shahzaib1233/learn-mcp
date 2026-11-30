import { describe, expect, it } from "vitest";
import { BATCH_SIZE, MAX_BYTES, MAX_ROWS, fingerprint, parseCsv, readImportCsv } from "../src/csv";
import { checkRow } from "../src/imports";

const HEADER = "customer_email,product_name,quantity,order_date";

describe("parseCsv", () => {
  it("reads plain rows, and ends with or without a final line break", () => {
    expect(parseCsv("a,b,c\n1,2,3\n")).toEqual([["a", "b", "c"], ["1", "2", "3"]]);
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("copes with Windows and old Mac line endings", () => {
    expect(parseCsv("a,b\r\n1,2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a,b\r1,2\r")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("reads quoted fields with commas, doubled quotes and line breaks inside", () => {
    expect(parseCsv('x,"Tea, black",3\n')).toEqual([["x", "Tea, black", "3"]]);
    expect(parseCsv('"say ""hi""",b\n')).toEqual([['say "hi"', "b"]]);
    expect(parseCsv('"line one\nline two",b\n')).toEqual([["line one\nline two", "b"]]);
  });

  it("keeps empty fields, skips blank lines, and treats a lone quote inside a field as text", () => {
    expect(parseCsv("a,,c\n,,\n")).toEqual([["a", "", "c"], ["", "", ""]]);
    expect(parseCsv("a,b\n\n\n1,2\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv('5" pipe,b\n')).toEqual([['5" pipe', "b"]]);
  });

  it("refuses a quote that never closes, with a message that says what to check", () => {
    expect(() => parseCsv('a,"oops\n1,2\n')).toThrow(/never closed/);
  });

  it("does not run or interpret anything: formulas and markup stay text", () => {
    expect(parseCsv("=1+1,<b>x</b>,@SUM(A1)\n")).toEqual([["=1+1", "<b>x</b>", "@SUM(A1)"]]);
  });
});

describe("readImportCsv", () => {
  it("accepts the header (any case, spaces around names) and numbers the rows from 1", () => {
    const read = readImportCsv(`Customer_Email , Product_Name,Quantity,Order_Date\na@b.co,Tea,2,\nc@d.co,Rice,1,2026-01-02\n`);
    expect(read.rows.map((r) => r.row)).toEqual([1, 2]);
    expect(read.rows[1]!.fields).toEqual(["c@d.co", "Rice", "1", "2026-01-02"]);
  });

  it("accepts a file that starts with a byte order mark (Excel adds one)", () => {
    expect(readImportCsv(`﻿${HEADER}\na@b.co,Tea,2,\n`).rows).toHaveLength(1);
  });

  it("refuses a wrong header, and shows the right one and what it found", () => {
    for (const bad of ["email,product,qty,date\nx,y,1,\n", "customer_email,product_name,quantity\nx,y,1\n", "customer_email,quantity,product_name,order_date\nx,1,y,\n", "a,b,c,d,e\n1,2,3,4,5\n"]) {
      expect(() => readImportCsv(bad), bad.slice(0, 20)).toThrow(/header must be exactly: customer_email,product_name,quantity,order_date/);
    }
  });

  it("refuses an empty file and a file with only a header", () => {
    expect(() => readImportCsv("   \n\n")).toThrow(/empty/);
    expect(() => readImportCsv(`${HEADER}\n`)).toThrow(/no orders/);
  });

  it("refuses too many rows, and too many bytes", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `c${i}@x.co,Tea,1,`).join("\n");
    expect(readImportCsv(`${HEADER}\n${rows(MAX_ROWS)}`).rows).toHaveLength(MAX_ROWS);
    expect(() => readImportCsv(`${HEADER}\n${rows(MAX_ROWS + 1)}`)).toThrow(new RegExp(`${MAX_ROWS + 1} orders; the most allowed is ${MAX_ROWS}`));
    expect(() => readImportCsv(`${HEADER}\n${"x".repeat(MAX_BYTES)}`)).toThrow(/most allowed is 60000/);
  });

  it("counts bytes, not characters", () => {
    expect(() => readImportCsv(`${HEADER}\n${"é".repeat(MAX_BYTES / 2 + 1)}`)).toThrow(/bytes/);
  });

  it("splits into batches of 50 in the tool, so the constant is what the docs say", () => {
    expect(BATCH_SIZE).toBe(50);
  });
});

describe("fingerprint", () => {
  it("is the same for the same file however its line endings or surrounding space are written", async () => {
    const a = await fingerprint(`${HEADER}\na@b.co,Tea,2,\n`);
    expect(await fingerprint(`${HEADER}\r\na@b.co,Tea,2,\r\n`)).toBe(a);
    expect(await fingerprint(`﻿${HEADER}\na@b.co,Tea,2,\n\n\n`)).toBe(a);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it("differs when anything real differs", async () => {
    expect(await fingerprint(`${HEADER}\na@b.co,Tea,2,\n`)).not.toBe(await fingerprint(`${HEADER}\na@b.co,Tea,3,\n`));
  });
});

describe("checkRow: a bad row is a failed row, never a crash", () => {
  const good = { row: 1, customer_email: " Ali@Example.COM ", product_name: " Black Tea 450g ", quantity: " 3 ", order_date: "" };

  it("cleans a good row and fills in today's date", () => {
    expect(checkRow(good, "2026-11-30")).toEqual({ ok: true, email: "ali@example.com", product: "Black Tea 450g", quantity: 3, date: "2026-11-30" });
    expect(checkRow({ ...good, order_date: "2026-02-28" }, "2026-11-30")).toMatchObject({ ok: true, date: "2026-02-28" });
  });

  it("explains each kind of mistake", () => {
    const reason = (change: object) => {
      const r = checkRow({ ...good, ...change }, "2026-11-30");
      expect(r.ok).toBe(false);
      return (r as { reason: string }).reason;
    };
    expect(reason({ customer_email: "not-an-email" })).toMatch(/is not an email address/);
    expect(reason({ customer_email: "" })).toMatch(/is not an email address/);
    expect(reason({ product_name: "  " })).toMatch(/product name is empty/);
    for (const quantity of ["0", "-1", "1.5", "abc", "", "1001", "99999", "1e3"]) expect(reason({ quantity }), quantity).toMatch(/whole number from 1 to 1000/);
    for (const order_date of ["30/11/2026", "2026-02-31", "2026-13-01", "tomorrow", "2026-1-1"]) expect(reason({ order_date }), order_date).toMatch(/not a real date/);
    expect(reason({ _fields: 3 })).toMatch(/3 fields; every line needs 4/);
  });

  it("keeps long bad values from filling the message", () => {
    const r = checkRow({ ...good, customer_email: "x".repeat(200) }, "2026-11-30") as { reason: string };
    expect(r.reason.length).toBeLessThan(120);
  });
});
