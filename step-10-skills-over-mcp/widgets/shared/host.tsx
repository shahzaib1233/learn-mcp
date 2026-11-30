import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import { useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./theme.css";
import { resultText, type ToolResultLike } from "./results";

// Everything the three widgets share about talking to the host (Claude, ChatGPT or any host that supports MCP Apps).
// Only the standard @modelcontextprotocol/ext-apps API is used: no window.openai, nothing specific to one client.
//
//   - useApp connects to the host. The host sends the tool's input (ontoolinput) and result (ontoolresult).
//   - useHostStyles applies the host's colours, fonts and light or dark theme as CSS variables.
//   - callTool asks the host to run one of this server's tools again (app.callServerTool).

export type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolResultLike>;

interface Options {
  name: string;
  /** Called with the arguments the model gave the tool that opened this widget. */
  onInput?: (args: Record<string, unknown>) => void;
  /** Called every time the tool produces a result for this widget. */
  onResult: (result: ToolResultLike) => void;
}

export function useWidgetHost({ name, onInput, onResult }: Options): { app: App | null; error: Error | null; callTool: CallTool } {
  // Handlers can change between renders; the connection is made once, so it reads the latest through refs.
  const input = useRef(onInput);
  const result = useRef(onResult);
  input.current = onInput;
  result.current = onResult;

  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created) => {
      created.ontoolinput = (params) => input.current?.((params.arguments ?? {}) as Record<string, unknown>);
      created.ontoolresult = (params) => result.current(params as ToolResultLike);
    },
  });
  useHostStyles(app);

  const callTool: CallTool = async (toolName, args) => {
    if (!app) return { isError: true, content: [{ type: "text", text: "Not connected to the chat yet. Try again in a moment." }] };
    try {
      return (await app.callServerTool({ name: toolName, arguments: args })) as ToolResultLike;
    } catch (caught) {
      // A refused or failed call must show a message, not break the widget.
      return { isError: true, content: [{ type: "text", text: caught instanceof Error ? caught.message : "The call failed." }] };
    }
  };
  return { app, error, callTool };
}

/** The "waiting" and "failed" states every widget shows before it has data. */
export function Waiting({ error, message }: { error: Error | null; message?: string | null }): ReactNode {
  if (error) return <div className="banner error" role="alert">Could not connect to the chat: {error.message}</div>;
  if (message) return <div className="banner error" role="alert">{message}</div>;
  return <div className="empty" role="status">Loading…</div>;
}

/** Turn a failed tool result into a message, or null if it succeeded. */
export const failure = (result: ToolResultLike): string | null => (result.isError ? resultText(result) : null);

export function mount(node: ReactNode) {
  createRoot(document.getElementById("root")!).render(node);
}
