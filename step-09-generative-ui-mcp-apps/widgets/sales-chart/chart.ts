import { monthLabel, truncate } from "../shared/format";
import type { SummaryPayload } from "../shared/results";

// The numbers behind the chart, kept apart from the drawing so they can be tested on their own.

export interface Bar {
  label: string;
  fullLabel: string;
  value: number;
}

/** The label column and value column of each kind of summary (see get_sales_summary). */
const COLUMN = { month: "month", product: "product", customer: "customer" } as const;

export function toBars(summary: SummaryPayload): Bar[] {
  const labelKey = COLUMN[summary.by];
  return summary.rows
    .map((row) => {
      const raw = String(row[labelKey] ?? "");
      const value = Number(row.revenue);
      return { label: summary.by === "month" ? monthLabel(raw) : truncate(raw, 22), fullLabel: raw, value };
    })
    .filter((bar) => Number.isFinite(bar.value));
}

/** A tidy top for the axis: 1, 2, 2.5 or 5 times a power of ten, at or above the biggest value. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

export interface Placed extends Bar {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Vertical columns, tallest = the axis top. */
export function columnLayout(bars: Bar[], width: number, height: number, top: number): Placed[] {
  if (bars.length === 0) return [];
  const slot = width / bars.length;
  const barWidth = Math.max(4, slot * 0.64);
  return bars.map((bar, i) => {
    const h = Math.max(0, (Math.max(0, bar.value) / top) * height);
    return { ...bar, x: i * slot + (slot - barWidth) / 2, y: height - h, width: barWidth, height: h };
  });
}

/** Horizontal bars, one per row, longest = the axis top. */
export function barLayout(bars: Bar[], width: number, rowHeight: number, top: number): Placed[] {
  return bars.map((bar, i) => ({
    ...bar,
    x: 0,
    y: i * rowHeight + 4,
    width: Math.max(0, (Math.max(0, bar.value) / top) * width),
    height: rowHeight - 10,
  }));
}
