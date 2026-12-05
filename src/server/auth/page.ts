/**
 * The sign-in page shown during OAuth authorize. Server-rendered, no JavaScript, light and dark.
 * Everything that came from the client (its name) or the user is escaped.
 */

export interface PageInput {
  pendingId: string;
  /** Fixed instance (single-instance mode) or null (the user enters one). */
  fixedInstance: string | null;
  instance: string;
  clientName: string;
  redirectHost: string;
  username: string;
  error: string;
  needTotp: boolean;
  /** Open the API-token form (after a token error or for external accounts). */
  tokenOpen: boolean;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CSS = `
:root{color-scheme:light dark;--bg:#f6f6f4;--card:#fff;--text:#1b1b1a;--text-2:#5f5f5b;--line:#e3e3df;--field:#fff;--accent:#1b1b1a;--on-accent:#fff;--danger:#b42318;--danger-bg:#fdf0ee;--focus:#2f6fde}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--card:#1c1c1b;--text:#ededeb;--text-2:#a3a39e;--line:#33332f;--field:#141414;--accent:#ededeb;--on-accent:#141414;--danger:#ff8a7a;--danger-bg:#2a1a17;--focus:#7aa7ff}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--text);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:32px}
h1{font-size:22px;line-height:1.3;font-weight:600;margin:0 0 8px}
p{margin:0}
.lead{color:var(--text-2);margin-bottom:24px}
.lead strong{color:var(--text);font-weight:600}
.meta{margin:0 0 16px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);font-size:13px}
.meta div{display:flex;justify-content:space-between;gap:16px;padding:12px 0}
.meta div+div{border-top:1px solid var(--line)}
.meta dt{color:var(--text-2)}
.meta dd{margin:0;color:var(--text);overflow-wrap:anywhere;text-align:right}
form{display:grid;gap:16px}
label{display:grid;gap:4px;font-size:13px;color:var(--text-2)}
input{font:inherit;color:var(--text);background:var(--field);border:1px solid var(--line);border-radius:8px;padding:10px 12px;width:100%}
input:focus-visible,button:focus-visible,summary:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.hint{font-size:13px;color:var(--text-2)}
.error{background:var(--danger-bg);color:var(--danger);border-radius:8px;padding:12px;font-size:13px;margin-bottom:16px}
.actions{display:flex;gap:8px;align-items:center;margin-top:8px}
button{font:inherit;font-weight:600;border-radius:8px;padding:10px 16px;border:1px solid transparent;cursor:pointer}
.primary{background:var(--accent);color:var(--on-accent);flex:1}
.quiet{background:transparent;color:var(--text-2);border-color:var(--line)}
details{margin-top:24px;border-top:1px solid var(--line);padding-top:16px}
summary{cursor:pointer;font-size:13px;color:var(--text-2)}
details form{margin-top:16px}
.fine{margin-top:24px;font-size:13px;color:var(--text-2)}
`;

export function renderSignIn(p: PageInput): string {
  const instanceField = (id: string) =>
    p.fixedInstance
      ? ""
      : `<label for="${id}">Vikunja address<input id="${id}" name="instance" type="text" inputmode="url" autocomplete="url" placeholder="vikunja.example.com" value="${esc(p.instance)}" required${id === "instance" && focus === "instance" ? " autofocus" : ""}></label>`;
  const hidden = `<input type="hidden" name="pending" value="${esc(p.pendingId)}">`;
  const instanceUrl = p.fixedInstance || (p.needTotp ? p.instance : "");
  const meta: [string, string][] = [];
  if (instanceUrl) meta.push(["Vikunja", new URL(instanceUrl).host]);
  if (p.needTotp) meta.push(["Account", p.username]);
  // Focus the first field that still needs typing.
  const focus = !p.fixedInstance && !p.instance ? "instance" : p.username ? "password" : "username";

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Connect to Vikunja</title><style>${CSS}</style></head>
<body><main>
<h1>Connect to Vikunja</h1>
<p class="lead"><strong>${esc(p.clientName)}</strong> asks to read and change your tasks. After you sign in you return to <strong>${esc(p.redirectHost)}</strong>.</p>
${meta.length ? `<dl class="meta">${meta.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
${p.error ? `<p class="error" role="alert">${esc(p.error)}</p>` : ""}
<form method="post" action="authorize">
${hidden}<input type="hidden" name="method" value="${p.needTotp ? "totp" : "password"}">
${p.needTotp ? "" : instanceField("instance")}
${
  p.needTotp
    ? `<label for="totp">Two-factor code<input id="totp" name="totp" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,8}" aria-describedby="totp-hint" required autofocus></label>
<p class="hint" id="totp-hint">The 6-digit code from your authenticator app.</p>`
    : `<label for="username">User name or email<input id="username" name="username" type="text" autocomplete="username" value="${esc(p.username)}" required${focus === "username" ? " autofocus" : ""}></label>
<label for="password">Password<input id="password" name="password" type="password" autocomplete="current-password" required${focus === "password" ? " autofocus" : ""}></label>`
}
<div class="actions"><button class="primary" type="submit" name="action" value="approve">Connect</button><button class="quiet" type="submit" name="action" value="deny" formnovalidate>Cancel</button></div>
</form>
<details${p.tokenOpen ? " open" : ""}><summary>Use an API token instead</summary>
<form method="post" action="authorize">
${hidden}<input type="hidden" name="method" value="token">
${instanceField("instance-t")}
<label for="api_token">API token<input id="api_token" name="api_token" type="password" autocomplete="off" required></label>
<p class="hint">Vikunja → Settings → API Tokens. Give it the project, task and label permissions.</p>
<div class="actions"><button class="primary" type="submit" name="action" value="approve">Connect with token</button></div>
</form></details>
<p class="fine">Your password is used once to create an API token named “vikunja-mcp-apps” in your Vikunja, and is not stored. You can revoke the token there at any time.</p>
</main></body></html>`;
}

export function renderMessage(title: string, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head>
<body><main><h1>${esc(title)}</h1><p class="lead">${esc(message)}</p></main></body></html>`;
}
