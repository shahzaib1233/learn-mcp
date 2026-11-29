// The three small pages a person sees while connecting: sign in, choose a company,
// and approve the connection. Better Auth sends the browser here (loginPage,
// postLogin.page and consentPage in src/auth.ts) with a signed query string, and
// these pages hand it back with each call so Better Auth can continue the flow.
//
// They are plain HTML and a little script, with no framework (widgets come in step 9).
// All text from the server is put on the page with textContent, never as HTML.

const STYLE = `
  :root { color-scheme: light dark; --bg: #f6f7f9; --card: #fff; --text: #14181f; --muted: #5b6573; --line: #d9dde3; --accent: #1d4ed8; --danger: #b42318; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0f1216; --card: #181c22; --text: #eef0f3; --muted: #a2abb8; --line: #2b323c; --accent: #6ea0ff; --danger: #ff8a80; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
  main { width: 100%; max-width: 400px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 24px; }
  h1 { font-size: 1.3rem; margin: 0 0 4px; }
  p.sub { color: var(--muted); margin: 0 0 16px; font-size: .9rem; }
  label { display: block; font-size: .85rem; margin: 12px 0 4px; }
  input { width: 100%; padding: 10px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--line); border-radius: 8px; }
  button { width: 100%; margin-top: 16px; padding: 10px; font: inherit; font-weight: 600; color: #fff; background: var(--accent); border: 0; border-radius: 8px; cursor: pointer; }
  button.secondary { color: var(--text); background: transparent; border: 1px solid var(--line); margin-top: 8px; }
  button:disabled { opacity: .6; cursor: wait; }
  .error { color: var(--danger); font-size: .9rem; min-height: 1.3em; margin-top: 12px; }
  ul { list-style: none; padding: 0; margin: 0; }
  li button { text-align: left; font-weight: 500; color: var(--text); background: transparent; border: 1px solid var(--line); }
  .tabs { display: flex; gap: 8px; margin-bottom: 8px; }
  .tabs button { margin: 0; color: var(--text); background: transparent; border: 1px solid var(--line); }
  .tabs button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
  .hidden { display: none; }
`;

// Shared by all three pages. oauthQuery() rebuilds the signed part of the page's
// query string, which Better Auth needs to continue the OAuth flow.
const SHARED_SCRIPT = `
  const params = new URLSearchParams(location.search);
  function oauthQuery() {
    const names = new Set(params.getAll("ba_param"));
    if (!params.has("sig") || names.size === 0) return undefined;
    const out = new URLSearchParams();
    for (const [key, value] of params) if (key === "sig" || names.has(key)) out.append(key, value);
    return out.toString();
  }
  async function call(path, body) {
    const query = oauthQuery();
    const response = await fetch("/api/auth" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(query ? { ...body, oauth_query: query } : body),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, data };
  }
  const $ = (id) => document.getElementById(id);
  const fail = (message) => { $("error").textContent = message || "Something went wrong. Please try again."; };
  // Better Auth answers with { url } when the flow continues somewhere else.
  function next(data, doneMessage) {
    if (data && data.url) location.href = data.url;
    else $("error").textContent = doneMessage;
  }
`;

const page = (title: string, body: string, script: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style nonce="NONCE">${STYLE}</style></head><body><main>${body}</main><script nonce="NONCE">${SHARED_SCRIPT}${script}</script></body></html>`;

const SIGN_IN = page(
  "Sign in · Stockroom Notes",
  `<h1>Stockroom Notes</h1>
   <p class="sub">Sign in to connect your notes to your AI assistant.</p>
   <div class="tabs"><button type="button" id="tab-in" aria-pressed="true">Sign in</button><button type="button" id="tab-up" aria-pressed="false">Create account</button></div>
   <form id="form">
     <div id="name-row" class="hidden"><label for="name">Your name</label><input id="name" autocomplete="name" maxlength="80"></div>
     <label for="email">Email</label><input id="email" type="email" autocomplete="email" required maxlength="254">
     <label for="password">Password (at least 10 characters)</label><input id="password" type="password" autocomplete="current-password" required minlength="10" maxlength="128">
     <button type="submit" id="go">Sign in</button>
     <div class="error" id="error" role="alert"></div>
   </form>`,
  `
  let signUp = false;
  function mode(up) {
    signUp = up;
    $("tab-in").setAttribute("aria-pressed", String(!up));
    $("tab-up").setAttribute("aria-pressed", String(up));
    $("name-row").classList.toggle("hidden", !up);
    $("name").required = up;
    $("password").autocomplete = up ? "new-password" : "current-password";
    $("go").textContent = up ? "Create account" : "Sign in";
    $("error").textContent = "";
  }
  $("tab-in").onclick = () => mode(false);
  $("tab-up").onclick = () => mode(true);
  $("form").onsubmit = async (event) => {
    event.preventDefault();
    $("go").disabled = true;
    const email = $("email").value.trim();
    const password = $("password").value;
    const { ok, data } = signUp
      ? await call("/sign-up/email", { name: $("name").value.trim(), email, password })
      : await call("/sign-in/email", { email, password });
    $("go").disabled = false;
    if (!ok) return fail(data.message);
    next(data, "You are signed in. Go back to your AI app and connect again.");
  };`,
);

const SELECT_COMPANY = page(
  "Choose a company · Stockroom Notes",
  `<h1>Which company?</h1>
   <p class="sub">You belong to more than one company. Your AI assistant will connect to the one you choose, and see only its notes and people.</p>
   <ul id="list"></ul>
   <div class="error" id="error" role="alert"></div>`,
  `
  async function choose(id) {
    const set = await call("/organization/set-active", { organizationId: id });
    if (!set.ok) return fail(set.data.message);
    const done = await call("/oauth2/continue", { postLogin: true });
    if (!done.ok) return fail(done.data.message);
    next(done.data, "Go back to your AI app and connect again.");
  }
  (async () => {
    const { ok, data } = await call("/organization/list");
    if (!ok) return fail("Please sign in first.");
    for (const company of data) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = company.name;
      button.onclick = () => choose(company.id);
      item.append(button);
      $("list").append(item);
    }
  })();`,
);

const CONSENT = page(
  "Allow access · Stockroom Notes",
  `<h1>Allow access?</h1>
   <p class="sub" id="who">Loading…</p>
   <p id="company"></p>
   <p>It will be able to read and write <strong>your own notes</strong> in this company, and nothing else. You can disconnect at any time.</p>
   <button type="button" id="allow">Allow</button>
   <button type="button" id="deny" class="secondary">Deny</button>
   <div class="error" id="error" role="alert"></div>`,
  `
  async function answer(accept) {
    $("allow").disabled = $("deny").disabled = true;
    const { ok, data } = await call("/oauth2/consent", { accept });
    if (!ok) { $("allow").disabled = $("deny").disabled = false; return fail(data.message); }
    next(data, "Done. Go back to your AI app.");
  }
  $("allow").onclick = () => answer(true);
  $("deny").onclick = () => answer(false);
  (async () => {
    const clientId = params.get("client_id");
    const client = clientId ? await call("/oauth2/public-client?client_id=" + encodeURIComponent(clientId)) : { ok: false, data: {} };
    $("who").textContent = (client.ok && client.data.client_name ? client.data.client_name : "An app") + " wants to connect to your Stockroom notes.";
    const session = await call("/get-session");
    const companies = await call("/organization/list");
    if (session.ok && companies.ok && session.data && session.data.session) {
      const active = companies.data.find((c) => c.id === session.data.session.activeOrganizationId) || (companies.data.length === 1 ? companies.data[0] : null);
      if (active) $("company").textContent = "Company: " + active.name + " · signed in as " + session.data.user.email;
    }
  })();`,
);

/** A page response with a strict Content-Security-Policy (only our own inline script and style run). */
function html(template: string): Response {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  return new Response(template.replaceAll("NONCE", nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

export const signInPage = () => html(SIGN_IN);
export const selectCompanyPage = () => html(SELECT_COMPANY);
export const consentPage = () => html(CONSENT);
