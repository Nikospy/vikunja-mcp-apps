/**
 * Signing in to a Vikunja instance on the user's behalf, during the OAuth authorize step.
 *
 * With username and password we get a short-lived session (JWT), use it once to create an API
 * token limited to the permission groups the tools use, and then forget the password and the JWT.
 * Users who sign in to Vikunja through an external provider (no password) paste an API token instead.
 */
import { publicFetch } from "./netguard.js";

/** Permission groups (and route keys) the tools need. Everything else stays off the token. */
const GROUPS: Record<string, "*" | string[]> = {
  projects: "*",
  projects_views: "*",
  projects_views_tasks: "*",
  projects_users: ["read_all"],
  tasks: "*",
  tasks_assignees: "*",
  tasks_comments: "*",
  tasks_labels: "*",
  tasks_relations: "*",
  labels: "*",
  filters: "*",
  other: ["user", "users"],
};

const TOKEN_TITLE = "vikunja-mcp-apps (AI assistant)";
const TOKEN_DAYS = 365;

export class VikunjaLoginError extends Error {
  constructor(
    message: string,
    /** totp: ask for a two-factor code; external: the account has no password here. */
    public readonly kind: "credentials" | "totp" | "external" | "instance" | "token" | "other" = "other",
  ) {
    super(message);
    this.name = "VikunjaLoginError";
  }
}

export interface VikunjaIdentity {
  id: number | null;
  username: string;
  name: string;
  timezone: string | null;
}

export interface SignedIn {
  token: string;
  tokenId: number | null;
  identity: VikunjaIdentity;
  /** The session, kept only for the rest of the authorize request (to revoke an older token). */
  jwt: string | null;
}

type Fetch = typeof fetch;

/** "vikunja.example.com" → "https://vikunja.example.com", without /api/v1 or a trailing slash. */
export function normalizeInstanceUrl(input: string): string {
  let value = input.trim();
  if (!value) throw new VikunjaLoginError("Enter the address of your Vikunja.", "instance");
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new VikunjaLoginError(`"${input}" is not a web address.`, "instance");
  }
  if (url.username || url.password) throw new VikunjaLoginError("Leave the user name out of the address.", "instance");
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/, "").replace(/\/api\/v[12]$/i, "");
}

async function call(f: Fetch, base: string, path: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> | unknown[] | null }> {
  let response: Response;
  try {
    response = await f(`${base}/api/v1${path}`, {
      ...init,
      headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers as Record<string, string>) },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const reason = (err as Error).name === "BlockedAddressError" ? (err as Error).message : `could not connect (${(err as Error).message})`;
    throw new VikunjaLoginError(`Vikunja at ${base} is not reachable: ${reason}`, "instance");
  }
  const text = await response.text();
  let body: Record<string, unknown> | unknown[] | null = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

/** Confirms the address is a Vikunja 2.x (this server uses /api/v2). */
export async function probeInstance(base: string, f: Fetch = publicFetch): Promise<{ version: string }> {
  const { status, body } = await call(f, base, "/info");
  const version = String((body as { version?: string } | null)?.version ?? "");
  if (status !== 200 || !version) throw new VikunjaLoginError(`${base} does not look like a Vikunja server.`, "instance");
  const major = Number(version.replace(/^v/, "").split(".")[0]);
  if (!(major >= 2)) throw new VikunjaLoginError(`This Vikunja is ${version}. vikunja-mcp-apps needs Vikunja 2.0 or newer.`, "instance");
  return { version };
}

function errorOf(body: unknown): { code: number; message: string } {
  const b = (body ?? {}) as { code?: number; message?: string };
  return { code: Number(b.code ?? 0), message: String(b.message ?? "") };
}

/** Password sign-in. Throws VikunjaLoginError with kind "totp" when a two-factor code is needed. */
export async function signInWithPassword(
  base: string,
  input: { username: string; password: string; totp?: string },
  f: Fetch = publicFetch,
): Promise<SignedIn> {
  if (!input.username.trim() || !input.password) throw new VikunjaLoginError("Enter your Vikunja user name and password.", "credentials");
  const login = await call(f, base, "/login", {
    method: "POST",
    body: JSON.stringify({ username: input.username.trim(), password: input.password, ...(input.totp ? { totp_passcode: input.totp.replace(/\s+/g, "") } : {}) }),
  });
  if (login.status === 429) throw new VikunjaLoginError("Vikunja is limiting sign-in attempts right now. Wait a minute, then try again.", "credentials");
  if (login.status !== 200) {
    const { code, message } = errorOf(login.body);
    if (code === 1017) {
      throw new VikunjaLoginError(input.totp ? "That two-factor code did not work. Try the current one." : "Enter the code from your authenticator app.", "totp");
    }
    if (code === 1011 || code === 1001) throw new VikunjaLoginError("Wrong user name or password.", "credentials");
    if (/third-party|openid|provider/i.test(message)) {
      throw new VikunjaLoginError("This account signs in through an external provider, so it has no Vikunja password. Use an API token instead.", "external");
    }
    throw new VikunjaLoginError(message || `Vikunja refused the sign-in (HTTP ${login.status}).`, "credentials");
  }
  const jwt = String((login.body as { token?: string }).token ?? "");
  if (!jwt) throw new VikunjaLoginError("Vikunja did not return a session.", "other");

  const auth = { Authorization: `Bearer ${jwt}` };
  const [routes, user] = await Promise.all([call(f, base, "/routes", { headers: auth }), call(f, base, "/user", { headers: auth })]);
  if (routes.status !== 200 || !routes.body || Array.isArray(routes.body)) throw new VikunjaLoginError("Could not read the token permissions this Vikunja offers.", "other");

  const permissions: Record<string, string[]> = {};
  for (const [group, wanted] of Object.entries(GROUPS)) {
    const available = Object.keys((routes.body as Record<string, Record<string, unknown>>)[group] ?? {});
    const keys = wanted === "*" ? available : wanted.filter((k) => available.includes(k));
    if (keys.length) permissions[group] = keys;
  }
  const expires = new Date(Date.now() + TOKEN_DAYS * 864e5).toISOString().replace(/\.\d{3}Z$/, "Z");
  const created = await call(f, base, "/tokens", { method: "PUT", headers: auth, body: JSON.stringify({ title: TOKEN_TITLE, permissions, expires_at: expires }) });
  const token = String((created.body as { token?: string } | null)?.token ?? "");
  if (created.status >= 300 || !token) {
    throw new VikunjaLoginError(errorOf(created.body).message || `Vikunja did not create an API token (HTTP ${created.status}).`, "other");
  }
  return { token, tokenId: Number((created.body as { id?: number }).id) || null, identity: identityOf(user.body, input.username), jwt };
}

function identityOf(body: unknown, fallback: string): VikunjaIdentity {
  const u = (body ?? {}) as { id?: number; username?: string; name?: string; settings?: { timezone?: string } };
  return { id: u.id ?? null, username: u.username ?? fallback, name: u.name || u.username || fallback, timezone: userTimezone(u.settings?.timezone) };
}

/** The user's own timezone, or null to use the server's TIMEZONE. "GMT" is Vikunja's unset default. */
export function userTimezone(value: string | undefined): string | null {
  if (!value || ["GMT", "UTC", "Etc/UTC", "Etc/GMT"].includes(value)) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

/** Pasted API token: check that it works for tasks and projects. */
export async function signInWithToken(base: string, token: string, f: Fetch = publicFetch): Promise<SignedIn> {
  const value = token.trim();
  if (!value) throw new VikunjaLoginError("Paste an API token.", "token");
  const auth = { Authorization: `Bearer ${value}` };
  const projects = await call(f, base, "/projects?per_page=1", { headers: auth });
  if (projects.status === 401 || projects.status === 403) {
    throw new VikunjaLoginError("Vikunja rejected this token, or it cannot read projects. Create one with the project and task permissions.", "token");
  }
  if (projects.status !== 200) throw new VikunjaLoginError(`Vikunja answered HTTP ${projects.status} to the token check.`, "token");
  const user = await call(f, base, "/user", { headers: auth });
  return { token: value, tokenId: null, identity: identityOf(user.status === 200 ? user.body : null, "API token"), jwt: null };
}

/** Deletes an API token we created earlier (best effort, while we still hold a session). */
export async function deleteToken(base: string, jwt: string, tokenId: number, f: Fetch = publicFetch): Promise<void> {
  await call(f, base, `/tokens/${tokenId}`, { method: "DELETE", headers: { Authorization: `Bearer ${jwt}` } }).catch(() => undefined);
}
