import { useState } from "react";
import { Waiting, failure, mount, useWidgetHost } from "../shared/host";
import { parseSummary, type SummaryPayload } from "../shared/results";
import { SalesChart } from "./SalesChart";

// Opened by the get_sales_summary tool. The buttons call it again through the host with another grouping.

function Root() {
  const [payload, setPayload] = useState<{ id: number; data: SummaryPayload } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const { error, callTool } = useWidgetHost({
    name: "stockroom-sales-chart",
    onResult: (result) => {
      const message = failure(result);
      const data = message ? null : parseSummary(result.structuredContent);
      if (data) {
        setProblem(null);
        setPayload((current) => ({ id: (current?.id ?? 0) + 1, data }));
      } else {
        setProblem(message ?? "The summary came back in a shape this view does not understand.");
      }
    },
  });

  async function reload(by: SummaryPayload["by"], months: number): Promise<SummaryPayload | string> {
    const result = await callTool("get_sales_summary", { by, months, limit: by === "month" ? 24 : 10 });
    return failure(result) ?? parseSummary(result.structuredContent) ?? "The summary came back in a shape this view does not understand.";
  }

  if (!payload) return <Waiting error={error} message={problem} />;
  return <SalesChart key={payload.id} initial={payload.data} reload={reload} />;
}

mount(<Root />);
