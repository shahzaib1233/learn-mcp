https://learn-mcp-step-09.shahzaibimtiazalone.workers.dev/mcp

# Step 09 notes: generative UI with MCP Apps widgets

**Done when** the model can answer a request by showing a table, a chart or a form (it chooses), each widget shows only the signed-in company's data, the form creates a real order through the same tool the model uses, and the same server works in Claude and ChatGPT because it uses only the standard MCP Apps APIs.

## How an MCP App works (what I built)

A widget-enabled tool is **two registrations**, not one:

1. **The tool** returns data (text for the model, `structuredContent` for the widget) and says which page shows it: `_meta.ui.resourceUri`. It does **not** return HTML.
2. **The resource** (a `ui://` address) serves that page, with the MIME type `text/html;profile=mcp-app`, which is how a host knows to show it as an interactive iframe rather than as source code.

The host reads the tool's `_meta`, fetches the resource, shows it in a sandboxed iframe, and passes the tool's input and result into it. The widget can call this server's tools again **through the host** (`app.callServerTool`). A host that does not support MCP Apps just shows the tool's text, so every tool still works without its widget.

| Tool | Widget | What it does |
| --- | --- | --- |
| `list_orders` | `ui://stockroom/orders-table.html` | Sortable table (click a heading), totals for what is shown, **Load more orders** calls `list_orders` again with the same filters and the cursor |
| `get_sales_summary` | `ui://stockroom/sales-chart.html` | Bar chart (columns by month, bars by product or customer), buttons to regroup (they call the tool again), "show as a table" for screen readers |
| `open_order_form` (new, read-only) | `ui://stockroom/order-form.html` | Form: customer, product lines (1 to 20), date, live total, **Create order** calls `create_order` and shows a receipt |

`create_order` is the same tool as in step 6, used by the model and by the form. `open_order_form` only fetches the customers and products to choose from (up to 50 each) and changes nothing.

## The widgets

- **React, bundled into single files.** `widgets/<name>/` has `index.html`, `main.tsx` and the component. `npm run build:widgets` (Vite, with `vite-plugin-singlefile`) makes one self-contained HTML file per widget (script and styles inlined, nothing to fetch) and writes them into `src/generated/widgets.ts` as strings that the Worker serves. That file is build output (git-ignored); `npm test`, `npm run typecheck` and `npm run deploy` build it first.
- **Only the standard API**: `@modelcontextprotocol/ext-apps` (`useApp`, `useHostStyles`, `callServerTool`, `ontoolinput`, `ontoolresult`). No `window.openai`, nothing specific to Claude or ChatGPT; a test searches each page for them.
- **Theming.** The host sends its colours and fonts as CSS variables (`--color-text-primary`, `--font-sans`, ...) and a light or dark theme; `useHostStyles` applies them. `widgets/shared/theme.css` reads those variables with plain fallbacks and has a dark fallback via `prefers-color-scheme`, so the widgets look right in a host that sends nothing.
- **Payload size.** Tool results are small (a page of at most 50 orders, at most 24 months of totals, 50 customers and 50 products for the form: under 20 KB, which a test checks). The pages are about **456 KB each** (132 KB compressed with gzip, measured): most of that is React and the MCP SDK the widget needs to talk to the host. They are fetched once per widget, not per call. A lighter build (for example Preact instead of React) would probably cut it a lot; I did not measure that, and kept React because the step is about React widgets.
- **No network, no secrets.** The pages declare no external domains (the host's default is to block everything), contain no company data (the same bytes for every company: a test compares them) and no connection details.
- **Accessibility.** Real `<table>`, `aria-sort` on headings, `aria-pressed` on the grouping buttons, `role="alert"` and `role="status"` for messages, labels on every field, a text description on the chart.

## Letting the model choose

The choice is made by the **tool descriptions**, so each says what it shows and when to use it: `list_orders` ("appears as a sortable table ... summarize it, do not repeat the whole list"), `get_sales_summary` ("appears as a bar chart that the user can regroup"), `open_order_form` ("when the user wants to enter an order but has not given the customer and products ... if they gave the details, call `create_order` directly"). Prompts that should each give a different widget:

| Say this | Expected |
| --- | --- |
| "Show me our latest orders." | table |
| "Show orders from Karachi Foods in November." | table with filters (the model passes `customerId` and dates) |
| "How are sales trending this year?" | chart (by month) |
| "Which products sell best?" | chart (by product) |
| "I want to enter a new order." | form |
| "Record an order for 3 Black Tea for Indus Mart." | no form: `create_order` directly (the details were given) |
| "Why did we give a lower discount last time?" | no widget: `search_sales_policy` |

## Tests

**192 tests pass**: 158 in the Workers runtime against real Neon databases and 34 widget tests in a pretend browser.

- **Worker** (`test/ui-resources.spec.ts`, in the Workers runtime against real Neon): the right tools carry `_meta.ui.resourceUri` (and the older `ui/resourceUri` key); three `ui://` resources with the MCP Apps type; each page is whole, self-contained and within a size budget; the same bytes for every company and free of IDs and secrets; no client-specific calls; unknown `ui://` addresses refused; `open_order_form` returns only the caller's customers; the calls the widgets make (`list_orders` with a cursor, the three summary groupings, `create_order`'s receipt) work. The older suites (auth, data, orders, RLS matrix, tenancy, policy, retrieval) all still pass: the cross-tenant test that said "this server offers no resources" now says "the only resources are the three widget pages", which are code, not company data.
- **Widgets** (`npm run test:widgets`, 34 tests in a pretend browser, jsdom): sorting, paging without repeats, a failed page keeps what is shown and offers a retry, one request at a time; chart numbers and regrouping, empty state, a failed regroup keeps the old chart; the form cannot be submitted incomplete, shows the total, **cannot send the order twice however fast the button is pressed** (`create_order` makes a new order every time), shows the server's message when refused, and starts again after a receipt; parsers refuse garbage instead of crashing.
- **A real browser.** `npm run harness` starts a tiny stand-in host (`scripts/host-harness/`) that uses the same `AppBridge` a real host uses: it loads each built page into a sandboxed iframe, sends the input and result, and answers the widget's tool calls with made-up data. I used it to look at the real pages (dark theme, chart, regrouping through the host, the form). It does **not** replace testing in Claude and ChatGPT, which I could not do from here.

## Test checklist for Claude and ChatGPT (you do this one)

| Check | Claude (web and Desktop) | ChatGPT |
| --- | --- | --- |
| Add `https://learn-mcp-step-09.shahzaibimtiazalone.workers.dev/mcp` and sign in | | |
| "Show me our latest orders." renders the table, **Load more orders** adds rows, headings sort | | |
| "How are sales trending?" renders the chart; By product / By customer regroup it | | |
| "I want to enter a new order." renders the form; choose a customer and a product; **Create order** shows a receipt; ask the model to list the newest order | | |
| Dark mode and light mode: colours follow the client | | |
| Narrow window (or phone app): the table scrolls sideways, nothing is cut off | | |
| Error states: ask for orders after removing yourself from the company (reconnect first), or create an order for a missing customer, and read the message | | |
| Take `claude.png` and `chatgpt.png` showing a widget in each | | |

Things that may differ between clients (I could not check): whether the widget iframe grows to the content or has a fixed height; how far "inline" widgets can use the full width; whether a client re-renders a widget when the same tool is called again or adds a new one below; whether `callServerTool` from the widget shows a permission prompt (Claude may ask the first time); and whether a client shows the model's own text beside the widget.

## Choices and honest notes

- **Elicitation or a widget?** The skill says to prefer elicitation for a flat form. A form with a **searchable customer list and a live total** is the case where a widget is worth its weight; a yes/no confirmation (step 16) is elicitation.
- **No separate "orders widget" for `create_order`.** The model can call it directly when it has the details; the form is for when it does not.
- **`create_order` has no idempotency key yet** (step 16), so the widget protects against double clicks itself and the receipt says the order number; a widget that loses its connection mid-call tells the person to check the orders list before trying again.
- **`list_orders`' widget keeps filters in the widget** (it remembers the tool's input) so "Load more" uses the same filters.
- **The page size.** See above: 456 KB each. A real client project would measure first-render time on a phone.

## Run it

```bash
cd step-09-generative-ui-mcp-apps
npm install
cp .dev.vars.example .dev.vars
npm run migrate:all && npm run embed      # as step 8
npm run build:widgets                     # builds the three pages into src/generated/
npm run typecheck && npm test             # Worker tests (long) and widget tests (fast)
npm run harness                           # then open http://localhost:5174 to look at the widgets
```

## What went wrong on the way

- **Shell-quoting an apostrophe broke my first widget files**, which has nothing to do with MCP Apps but cost time: files with apostrophes in comments are written with the editor tool, not a shell heredoc.
- **The widget bundles are bigger than I expected** (456 KB). Most of it is React plus the MCP SDK's client code that `@modelcontextprotocol/ext-apps` pulls in. It is within the Worker's limits (1.1 MB compressed for the whole Worker), so I measured it, wrote the budget into a test and left it.
- **My cross-tenant test from step 7** said the server has no resources. It was true, and now it was wrong for a good reason; I changed it to say what is now true rather than loosening it.
