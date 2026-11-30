import { useState } from "react";
import { money } from "../shared/format";
import type { SummaryPayload } from "../shared/results";
import { barLayout, columnLayout, niceMax, toBars } from "./chart";

// A bar chart of get_sales_summary, drawn as plain SVG (no chart library, so the bundle stays small).
// The buttons ask the host to run the tool again with a different grouping; the chart is also available as a
// table, which is what a screen reader reads.

type By = SummaryPayload["by"];

interface Props {
  initial: SummaryPayload;
  /** Ask for a different summary. Returns it, or a message to show if it failed. */
  reload: (by: By, months: number) => Promise<SummaryPayload | string>;
}

const GROUPINGS: { by: By; label: string }[] = [
  { by: "month", label: "By month" },
  { by: "product", label: "By product" },
  { by: "customer", label: "By customer" },
];

export function SalesChart({ initial, reload }: Props) {
  const [summary, setSummary] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(by: By) {
    if (by === summary.by || loading) return;
    setLoading(true);
    setError(null);
    const next = await reload(by, summary.months);
    setLoading(false);
    if (typeof next === "string") return setError(next);
    setSummary(next);
  }

  const bars = toBars(summary);
  const top = niceMax(Math.max(0, ...bars.map((b) => b.value)));
  const vertical = summary.by === "month";
  const description = `Revenue ${summary.by === "month" ? "per month" : `by ${summary.by}`} over the last ${summary.months} months: ${bars
    .map((b) => `${b.fullLabel} ${money(b.value)}`)
    .join(", ")}.`;

  return (
    <section aria-label="Sales chart">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
        <div>
          <h2>Sales {summary.by === "month" ? "per month" : `by ${summary.by}`}</h2>
          <div className="muted">
            Last {summary.months} months · total revenue {money(summary.totalRevenue)}
          </div>
        </div>
        <div className="row" role="group" aria-label="Group sales by">
          {GROUPINGS.map((g) => (
            <button key={g.by} type="button" className="sk" aria-pressed={summary.by === g.by} disabled={loading} onClick={() => choose(g.by)}>
              {g.label}
            </button>
          ))}
        </div>
      </div>

      {bars.length === 0 ? (
        <div className="card empty">No sales in this period.</div>
      ) : (
        <div className="card" style={{ padding: 12 }}>
          {vertical ? <Columns bars={bars} top={top} label={description} /> : <Rows bars={bars} top={top} label={description} />}
        </div>
      )}
      {error ? <div className="banner error" role="alert">{error}</div> : null}

      <details style={{ marginTop: 8 }}>
        <summary className="muted">Show as a table</summary>
        <div className="card wrap" style={{ marginTop: 6 }}>
          <table>
            <thead>
              <tr>
                <th>{summary.by === "month" ? "Month" : summary.by === "product" ? "Product" : "Customer"}</th>
                <th className="num">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {bars.map((b) => (
                <tr key={b.fullLabel}>
                  <td>{b.fullLabel}</td>
                  <td className="num">{money(b.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

const W = 640;

function Columns({ bars, top, label }: { bars: ReturnType<typeof toBars>; top: number; label: string }) {
  const height = 180;
  const placed = columnLayout(bars, W, height, top);
  return (
    <svg viewBox={`0 0 ${W} ${height + 34}`} width="100%" role="img" aria-label={label} style={{ display: "block", maxHeight: 280 }}>
      <line x1={0} y1={height} x2={W} y2={height} stroke="var(--sk-line)" />
      <text x={0} y={10} fontSize="11" fill="var(--sk-muted)">{money(top)}</text>
      {placed.map((bar) => (
        <g key={bar.fullLabel}>
          <title>{`${bar.fullLabel}: ${money(bar.value)}`}</title>
          <rect x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx={3} fill="var(--sk-accent)" />
          <text x={bar.x + bar.width / 2} y={height + 14} fontSize="10" textAnchor="middle" fill="var(--sk-muted)">{bar.label}</text>
        </g>
      ))}
    </svg>
  );
}

function Rows({ bars, top, label }: { bars: ReturnType<typeof toBars>; top: number; label: string }) {
  const rowHeight = 28;
  const labelWidth = 170;
  const placed = barLayout(bars, W - labelWidth - 70, rowHeight, top);
  return (
    <svg viewBox={`0 0 ${W} ${bars.length * rowHeight + 8}`} width="100%" role="img" aria-label={label} style={{ display: "block" }}>
      {placed.map((bar) => (
        <g key={bar.fullLabel}>
          <title>{`${bar.fullLabel}: ${money(bar.value)}`}</title>
          <text x={0} y={bar.y + bar.height / 2 + 4} fontSize="12" fill="var(--sk-text)">{bar.label}</text>
          <rect x={labelWidth} y={bar.y} width={bar.width} height={bar.height} rx={3} fill="var(--sk-accent)" />
          <text x={labelWidth + bar.width + 6} y={bar.y + bar.height / 2 + 4} fontSize="11" fill="var(--sk-muted)">{money(bar.value)}</text>
        </g>
      ))}
    </svg>
  );
}
