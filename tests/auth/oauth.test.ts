/**
 * OAuth end to end against a live Vikunja (2.x), with the official MCP client doing discovery,
 * registration, PKCE and token exchange the way Claude or ChatGPT would.
 *
 *   RUN_OAUTH=1 VIKUNJA_URL=http://localhost:3456 VIKUNJA_USER=demo VIKUNJA_PASSWORD=... npx vitest run tests/auth
 * Creates API tokens and a second user (for two-factor sign-in) in that Vikunja. The tests sign in
 * often: start the test Vikunja with VIKUNJA_RATELIMIT_NOAUTHLIMIT=1000.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, type OAuthClientProvider, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

const RUN = process.env.RUN_OAUTH === "1";
const VK = (process.env.VIKUNJA_URL ?? "").replace(/\/+$/, "");
const USER = process.env.VIKUNJA_USER ?? "demo";
const PASSWORD = process.env.VIKUNJA_PASSWORD ?? "";
const SINGLE = 3994;
const MULTI = 3992;
const MULTI_PRIVATE = 3991;
const SHARED = 3990;
const SHARED_OPEN = 3989;
const CIMD_PORT = 3993;
const REDIRECT = "http://127.0.0.1:47123/callback";

const procs: ChildProcess[] = [];
const servers = new Map<number, ChildProcess>();
const dirs: string[] = [];
let cimdServer: Server;
let sharedToken = "";

const dataDirs = new Map<number, string>();

async function startServer(port: number, env: Record<string, string>) {
  const dir = dataDirs.get(port) ?? mkdtempSync(join(tmpdir(), "vmcp-oauth-"));
  dataDirs.set(port, dir);
  dirs.push(dir);
  const p = spawn("npx", ["tsx", "src/server/cli.ts", "--http"], {
    env: {
      ...process.env,
      PORT: String(port),
      PUBLIC_URL: `http://127.0.0.1:${port}/mcp`,
      MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL: "true",
      DATA_DIR: dir,
      LOG_LEVEL: "warn",
      VIKUNJA_TOKEN: "",
      MCP_AUTH_TOKEN: "",
      ...env,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  procs.push(p);
  servers.set(port, p);
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return;
    } catch {
      // starting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server on ${port} did not start`);
}

// ---------------------------------------------------------------- helpers

const b64url = (b: Buffer) => b.toString("base64url");
function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

async function register(port: number, body: Record<string, unknown> = {}) {
  const r = await fetch(`http://127.0.0.1:${port}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...body }),
  });
  return { status: r.status, body: (await r.json()) as Record<string, string> };
}

function authorizeUrl(port: number, clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const u = new URL(`http://127.0.0.1:${port}/oauth/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: `http://127.0.0.1:${port}/mcp`, ...extra })) {
    u.searchParams.set(k, v);
  }
  return u;
}

/** Opens the sign-in page and submits a form the way a browser would. */
async function signIn(url: URL | string, fields: Record<string, string>) {
  const page = await fetch(url);
  const html = await page.text();
  const pendingId = html.match(/name="pending" value="([^"]+)"/)?.[1];
  if (!pendingId) return { status: page.status, html, location: null as string | null };
  return submit(new URL(url), pendingId, fields);
}

async function submit(url: URL, pendingId: string, fields: Record<string, string>) {
  const r = await fetch(new URL("/oauth/authorize", url), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ pending: pendingId, action: "approve", method: "password", ...fields }),
    redirect: "manual",
  });
  return { status: r.status, html: r.status === 302 ? "" : await r.text(), location: r.headers.get("location"), pendingId };
}

async function token(port: number, params: Record<string, string>) {
  const r = await fetch(`http://127.0.0.1:${port}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { status: r.status, body: (await r.json()) as Record<string, string | number> };
}

async function mcpStatus(port: number, accessToken?: string) {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  return { status: r.status, challenge: r.headers.get("www-authenticate") ?? "" };
}

/** Full code flow by hand; returns the token response. */
async function codeFlow(port: number, fields: Record<string, string>) {
  const { body: client } = await register(port);
  const { verifier, challenge } = pkce();
  const res = await signIn(authorizeUrl(port, client.client_id, challenge), fields);
  expect(res.location, res.html.slice(0, 300)).toBeTruthy();
  const code = new URL(res.location!).searchParams.get("code")!;
  const t = await token(port, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT });
  return { client, t, code, verifier };
}

async function vikunjaJwt(username: string, password: string, totp?: string) {
  const r = await fetch(`${VK}/api/v1/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password, ...(totp ? { totp_passcode: totp } : {}) }) });
  return ((await r.json()) as { token: string }).token;
}

function totpCode(base32: string, offset = 0) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of base32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}

// ---------------------------------------------------------------- tests

describe.skipIf(!RUN)("OAuth sign-in to Vikunja", () => {
  beforeAll(async () => {
    cimdServer = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ client_id: `http://127.0.0.1:${CIMD_PORT}/client.json`, client_name: "Metadata Document Client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }));
    });
    await new Promise<void>((r) => cimdServer.listen(CIMD_PORT, "127.0.0.1", () => r()));
    const jwt = await vikunjaJwt(USER, PASSWORD);
    const routes = (await (await fetch(`${VK}/api/v1/routes`, { headers: { authorization: `Bearer ${jwt}` } })).json()) as Record<string, Record<string, unknown>>;
    const all = Object.fromEntries(["projects", "tasks", "labels", "projects_views", "projects_views_tasks"].map((g) => [g, Object.keys(routes[g])]));
    sharedToken = ((await (await fetch(`${VK}/api/v1/tokens`, { method: "PUT", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify({ title: "shared", permissions: all, expires_at: "2030-01-01T00:00:00Z" }) })).json()) as { token: string }).token;
    await Promise.all([
      startServer(SINGLE, { VIKUNJA_URL: VK }),
      startServer(MULTI, { VIKUNJA_URL: "" }),
      startServer(MULTI_PRIVATE, { VIKUNJA_URL: "", VIKUNJA_ALLOW_PRIVATE: "true" }),
      startServer(SHARED, { VIKUNJA_URL: VK, VIKUNJA_TOKEN: sharedToken, MCP_AUTH_TOKEN: "static-token-0123456789" }),
      startServer(SHARED_OPEN, { VIKUNJA_URL: VK, VIKUNJA_TOKEN: sharedToken, MCP_AUTH_TOKEN: "" }),
    ]);
  }, 90_000);

  afterAll(() => {
    for (const p of procs) p.kill();
    cimdServer?.close();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it("publishes discovery metadata and challenges unauthenticated requests", async () => {
    const challenge = await mcpStatus(SINGLE);
    expect(challenge.status).toBe(401);
    expect(challenge.challenge).toContain(`resource_metadata="http://127.0.0.1:${SINGLE}/.well-known/oauth-protected-resource/mcp"`);
    const prm = (await (await fetch(`http://127.0.0.1:${SINGLE}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    expect(prm.resource).toBe(`http://127.0.0.1:${SINGLE}/mcp`);
    expect(prm.authorization_servers).toEqual([`http://127.0.0.1:${SINGLE}`]);
    const as = (await (await fetch(`http://127.0.0.1:${SINGLE}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as).toMatchObject({ code_challenge_methods_supported: ["S256"], client_id_metadata_document_supported: true, registration_endpoint: `http://127.0.0.1:${SINGLE}/oauth/register` });
  });

  it("official MCP client: discovery, registration, sign-in, tools", async () => {
    let authUrl: URL | undefined;
    let verifier = "";
    let info: Record<string, unknown> | undefined;
    let tokens: Record<string, unknown> | undefined;
    const provider: OAuthClientProvider = {
      get redirectUrl() {
        return REDIRECT;
      },
      get clientMetadata() {
        return { client_name: "SDK test client", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
      },
      clientInformation: () => info as never,
      saveClientInformation: (i) => void (info = i as never),
      tokens: () => tokens as never,
      saveTokens: (t) => void (tokens = t as never),
      redirectToAuthorization: (url) => void (authUrl = url),
      saveCodeVerifier: (v) => void (verifier = v),
      codeVerifier: () => verifier,
    };
    const url = new URL(`http://127.0.0.1:${SINGLE}/mcp`);
    const first = new StreamableHTTPClientTransport(url, { authProvider: provider });
    await expect(new Client({ name: "t", version: "1" }).connect(first)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(authUrl?.searchParams.get("code_challenge_method")).toBe("S256");

    const res = await signIn(authUrl!, { username: USER, password: PASSWORD });
    expect(res.status).toBe(302);
    const back = new URL(res.location!);
    expect(back.searchParams.get("iss")).toBe(`http://127.0.0.1:${SINGLE}`);
    await first.finishAuth(back.searchParams);
    expect(tokens?.access_token).toBeTruthy();

    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(20);
    const dashboard = await client.callTool({ name: "vikunja_show_dashboard", arguments: {} });
    expect(dashboard.isError).toBeFalsy();
    expect(JSON.stringify(dashboard.content)).toContain("Dashboard for");
    const board = await client.callTool({ name: "vikunja_show_board", arguments: {} });
    expect(JSON.stringify(board.content)).not.toContain("cannot read kanban views"); // the minted token has the views permissions
    await client.close();

    // The token we minted is visible (and revocable) in the user's Vikunja.
    const jwt = await vikunjaJwt(USER, PASSWORD);
    const list = (await (await fetch(`${VK}/api/v1/tokens`, { headers: { authorization: `Bearer ${jwt}` } })).json()) as { title: string }[];
    expect(list.some((t) => t.title.startsWith("vikunja-mcp-apps"))).toBe(true);
  }, 60_000);

  it("rejects a wrong password on the page and keeps the user on it", async () => {
    const { body: client } = await register(SINGLE);
    const res = await signIn(authorizeUrl(SINGLE, client.client_id, pkce().challenge), { username: USER, password: "wrong-password" });
    expect(res.status).toBe(400);
    expect(res.html).toContain("Wrong user name or password");
  });

  it("refuses unregistered redirect URIs without redirecting, and requires PKCE", async () => {
    const { body: client } = await register(SINGLE);
    const bad = await fetch(authorizeUrl(SINGLE, client.client_id, pkce().challenge, { redirect_uri: "https://evil.example/cb" }), { redirect: "manual" });
    expect(bad.status).toBe(400);
    const noPkce = await fetch(authorizeUrl(SINGLE, client.client_id, "", { code_challenge_method: "plain" }), { redirect: "manual" });
    expect(noPkce.status).toBe(302);
    expect(new URL(noPkce.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
    const reg = await register(SINGLE, { redirect_uris: ["http://evil.example/cb"] });
    expect(reg.status).toBe(400);
  });

  it("checks PKCE and treats a reused code as theft", async () => {
    const { body: client } = await register(SINGLE);
    const { verifier, challenge } = pkce();
    const res = await signIn(authorizeUrl(SINGLE, client.client_id, challenge), { username: USER, password: PASSWORD });
    const code = new URL(res.location!).searchParams.get("code")!;
    const wrong = await token(SINGLE, { grant_type: "authorization_code", code, code_verifier: pkce().verifier, client_id: client.client_id, redirect_uri: REDIRECT });
    expect(wrong.body.error).toBe("invalid_grant");
    // The failed attempt used the code up; the grant behind it is revoked.
    const again = await token(SINGLE, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT });
    expect(again.body.error).toBe("invalid_grant");

    const ok = await codeFlow(SINGLE, { username: USER, password: PASSWORD });
    expect((await mcpStatus(SINGLE, String(ok.t.body.access_token))).status).toBe(200);
    const reuse = await token(SINGLE, { grant_type: "authorization_code", code: ok.code, code_verifier: ok.verifier, client_id: ok.client.client_id, redirect_uri: REDIRECT });
    expect(reuse.body.error).toBe("invalid_grant");
    expect((await mcpStatus(SINGLE, String(ok.t.body.access_token))).status).toBe(401);
  }, 30_000);

  it("rotates refresh tokens and revokes everything when an old one comes back", async () => {
    const { client, t } = await codeFlow(SINGLE, { username: USER, password: PASSWORD });
    const r1 = await token(SINGLE, { grant_type: "refresh_token", refresh_token: String(t.body.refresh_token), client_id: client.client_id });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(t.body.refresh_token);
    expect((await mcpStatus(SINGLE, String(r1.body.access_token))).status).toBe(200);
    const replay = await token(SINGLE, { grant_type: "refresh_token", refresh_token: String(t.body.refresh_token), client_id: client.client_id });
    expect(replay.body.error).toBe("invalid_grant");
    expect((await mcpStatus(SINGLE, String(r1.body.access_token))).status).toBe(401);
  }, 30_000);

  it("accepts a client identified by a metadata document URL", async () => {
    const { verifier, challenge } = pkce();
    const clientId = `http://127.0.0.1:${CIMD_PORT}/client.json`;
    const page = await fetch(authorizeUrl(SINGLE, clientId, challenge));
    expect(await page.text()).toContain("Metadata Document Client");
    const res = await signIn(authorizeUrl(SINGLE, clientId, challenge), { username: USER, password: PASSWORD });
    const code = new URL(res.location!).searchParams.get("code")!;
    const t = await token(SINGLE, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT });
    expect(t.status).toBe(200);
  }, 30_000);

  it("signs in with a pasted API token", async () => {
    const jwt = await vikunjaJwt(USER, PASSWORD);
    const routes = (await (await fetch(`${VK}/api/v1/routes`, { headers: { authorization: `Bearer ${jwt}` } })).json()) as Record<string, Record<string, unknown>>;
    const permissions = Object.fromEntries(["projects", "tasks", "labels"].map((g) => [g, Object.keys(routes[g])]));
    const created = (await (await fetch(`${VK}/api/v1/tokens`, { method: "PUT", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify({ title: "pasted", permissions, expires_at: "2030-01-01T00:00:00Z" }) })).json()) as { token: string };
    const { t } = await codeFlow(SINGLE, { method: "token", api_token: created.token });
    expect((await mcpStatus(SINGLE, String(t.body.access_token))).status).toBe(200);
  }, 30_000);

  it("asks for a two-factor code in a second step", async () => {
    const name = `totp${Date.now() % 100000}`;
    await fetch(`${VK}/api/v1/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: name, email: `${name}@example.com`, password: "totp-password-123" }) });
    const jwt = await vikunjaJwt(name, "totp-password-123");
    const enroll = (await (await fetch(`${VK}/api/v1/user/settings/totp/enroll`, { method: "POST", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify({ password: "totp-password-123" }) })).json()) as { secret: string };
    const enabled = await fetch(`${VK}/api/v1/user/settings/totp/enable`, { method: "POST", headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify({ passcode: totpCode(enroll.secret), password: "totp-password-123" }) });
    expect(enabled.ok).toBe(true);

    const { body: client } = await register(SINGLE);
    const step1 = await signIn(authorizeUrl(SINGLE, client.client_id, pkce().challenge), { username: name, password: "totp-password-123" });
    expect(step1.status).toBe(400);
    expect(step1.html).toContain("Two-factor code");
    expect(step1.html).not.toContain('name="password"');
    // Vikunja rejects a passcode used for enabling; wait for the next window if needed.
    await new Promise((r) => setTimeout(r, 30_000 - (Date.now() % 30_000) + 500));
    const step2 = await submit(new URL(`http://127.0.0.1:${SINGLE}/`), step1.pendingId!, { method: "totp", totp: totpCode(enroll.secret) });
    expect(step2.status, step2.html.slice(0, 300)).toBe(302);
    expect(new URL(step2.location!).searchParams.get("code")).toBeTruthy();
  }, 60_000);

  it("multi-instance: asks for the address and refuses private networks", async () => {
    const { body: client } = await register(MULTI);
    const page = await (await fetch(authorizeUrl(MULTI, client.client_id, pkce().challenge))).text();
    expect(page).toContain('name="instance"');
    const blocked = await signIn(authorizeUrl(MULTI, client.client_id, pkce().challenge), { instance: VK, username: USER, password: PASSWORD });
    expect(blocked.status).toBe(400);
    expect(blocked.html).toMatch(/private or reserved network/);
    const notVikunja = await signIn(authorizeUrl(MULTI, client.client_id, pkce().challenge), { instance: "localhost.invalid", username: USER, password: PASSWORD });
    expect(notVikunja.html).toMatch(/not reachable/);
  }, 30_000);

  it("multi-instance: signs in to the address the user enters (private networks allowed by config)", async () => {
    const { t } = await codeFlow(MULTI_PRIVATE, { instance: VK, username: USER, password: PASSWORD });
    expect((await mcpStatus(MULTI_PRIVATE, String(t.body.access_token))).status).toBe(200);
  }, 30_000);

  it("keeps the old shared bearer token working next to OAuth, and never opens the shared account", async () => {
    expect((await mcpStatus(SHARED, "static-token-0123456789")).status).toBe(200);
    expect((await mcpStatus(SHARED)).status).toBe(401);
    expect((await mcpStatus(SHARED, "wrong")).status).toBe(401);
    const { t } = await codeFlow(SHARED, { username: USER, password: PASSWORD });
    expect((await mcpStatus(SHARED, String(t.body.access_token))).status).toBe(200);
    // VIKUNJA_TOKEN without MCP_AUTH_TOKEN while OAuth is on: anonymous requests must not get the shared account.
    expect((await mcpStatus(SHARED_OPEN)).status).toBe(401);
  }, 30_000);

  it("keeps sessions across a restart and replaces the Vikunja token on reconnect", async () => {
    const { client, t } = await codeFlow(SINGLE, { username: USER, password: PASSWORD });
    servers.get(SINGLE)!.kill();
    await new Promise((r) => setTimeout(r, 800));
    await startServer(SINGLE, { VIKUNJA_URL: VK });
    expect((await mcpStatus(SINGLE, String(t.body.access_token))).status).toBe(200);

    const count = async () => {
      const jwt = await vikunjaJwt(USER, PASSWORD);
      const list = (await (await fetch(`${VK}/api/v1/tokens`, { headers: { authorization: `Bearer ${jwt}` } })).json()) as { title: string }[];
      return list.filter((x) => x.title.startsWith("vikunja-mcp-apps")).length;
    };
    const before = await count();
    const { verifier, challenge } = pkce();
    const res = await signIn(authorizeUrl(SINGLE, client.client_id, challenge), { username: USER, password: PASSWORD });
    const code = new URL(res.location!).searchParams.get("code")!;
    expect((await token(SINGLE, { grant_type: "authorization_code", code, code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT })).status).toBe(200);
    expect(await count()).toBe(before);
    // The old session belonged to the replaced grant.
    expect((await mcpStatus(SINGLE, String(t.body.access_token))).status).toBe(401);
  }, 60_000);

  it("a real browser can submit the sign-in form and lands on the redirect with a code", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      let landed = "";
      // Playwright does not route the target of a redirect, so the callback gets a real listener.
      const callback = createServer((req, res) => {
        landed = `http://127.0.0.1:47123${req.url}`;
        res.end("ok");
      });
      await new Promise<void>((r) => callback.listen(47123, "127.0.0.1", () => r()));
      onTestFinished(() => void callback.close());
      const { body: client } = await register(SINGLE);
      await page.goto(authorizeUrl(SINGLE, client.client_id, pkce().challenge).toString());
      await page.fill('input[name="username"]', USER);
      await page.fill('input[name="password"]', PASSWORD);
      await page.click('button[value="approve"]');
      await page.waitForURL(`${REDIRECT}**`, { timeout: 10_000 }).catch(async (e) => {
        throw new Error(`stayed on ${page.url()}: ${(await page.textContent("body"))?.slice(0, 300)} (${e.message.slice(0, 80)})`);
      });
      expect(new URL(landed).searchParams.get("code")).toBeTruthy();
    } finally {
      await browser.close();
    }
  }, 30_000);
});
