/**
 * OAuth 2.1 authorization server for MCP clients (Claude, ChatGPT, Claude Code, Cursor …).
 *
 * The user signs in to Vikunja on our authorize page; we keep a Vikunja API token for them and
 * hand the client our own short-lived access token plus a rotating refresh token.
 *
 * Implements: RFC 8414 metadata, RFC 9728 protected resource metadata (via the SDK router),
 * RFC 7591 dynamic client registration, client ID metadata documents (URL client_id),
 * authorization code + PKCE S256 only, RFC 8707 resource binding, RFC 9207 `iss` in the redirect,
 * refresh token rotation with reuse detection, RFC 7009 revocation.
 */
import { createHash, randomBytes } from "node:crypto";
import { mcpAuthMetadataRouter } from "@modelcontextprotocol/express";
import { type AuthInfo, OAuthError, OAuthErrorCode, type OAuthMetadata, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import type { Config } from "../config.js";
import type { ToolContext } from "../context.js";
import { logger } from "../logger.js";
import { VikunjaClient } from "../vikunja/client.js";
import { publicFetch } from "./netguard.js";
import { renderMessage, renderSignIn } from "./page.js";
import { type AuthStore, type ClientRecord, hash, randomToken, safeEqual } from "./store.js";
import { deleteToken, normalizeInstanceUrl, probeInstance, type SignedIn, signInWithPassword, signInWithToken, VikunjaLoginError } from "./vikunja-login.js";

export interface OAuthOptions {
  config: Config;
  store: AuthStore;
  /** Public URL of the MCP endpoint, e.g. https://mcp.example.com/mcp. */
  publicUrl: string;
  /** Single-instance mode: every user signs in to this Vikunja. Null: the user enters an address. */
  fixedInstance: string | null;
  /** Multi-instance mode: also accept Vikunja addresses on private networks. */
  allowPrivateInstances: boolean;
  /** Local testing: http issuer and http client metadata URLs. */
  insecure: boolean;
  accessTtlSec?: number;
  refreshTtlSec?: number;
}

const SCOPE = "vikunja";
const PENDING_TTL = 15 * 60_000;
const CODE_TTL = 60_000;

interface Pending {
  client: ClientRecord;
  redirectUri: string;
  state: string | undefined;
  codeChallenge: string;
  resource: string;
  scope: string;
  expiresAt: number;
  attempts: number;
  /** Two-factor step: the instance, user name and (encrypted, memory only) password from step one. */
  totp?: { instance: string; username: string; passwordEnc: string };
}

interface Code {
  grantId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  scope: string;
  expiresAt: number;
  used: boolean;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const BAD_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:", "ftp:"]);

/** https anywhere, http only on loopback (RFC 8252), or a private-use app scheme. */
export function isAllowedRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return LOOPBACK.has(url.hostname);
  return !BAD_SCHEMES.has(url.protocol) && /^[a-z][a-z0-9+.-]*:$/.test(url.protocol);
}

/** Exact match, except that loopback redirects may use any port (RFC 8252 §7.3). */
export function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const a = new URL(registered);
    const b = new URL(requested);
    return a.protocol === "http:" && LOOPBACK.has(a.hostname) && a.hostname === b.hostname && a.protocol === b.protocol && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
const sameResource = (a: string, b: string) => a.replace(/#.*$/, "").replace(/\/$/, "") === b.replace(/#.*$/, "").replace(/\/$/, "");

/** Fixed-window limiter per key. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) {
      if (hits.size > 10_000) hits.clear();
      hits.set(key, { n: 1, reset: now + windowMs });
      return true;
    }
    h.n++;
    return h.n <= max;
  };
}

export function createOAuth(opts: OAuthOptions) {
  const { store, config } = opts;
  const accessTtl = opts.accessTtlSec ?? 3600;
  const refreshTtl = opts.refreshTtlSec ?? 30 * 86400;
  const resourceUrl = new URL(opts.publicUrl);
  const resource = resourceUrl.toString();
  const base = resource.replace(/\/mcp\/?$/, "").replace(/\/$/, "");
  const issuer = base;
  const instanceFetch: typeof fetch = opts.fixedInstance || opts.allowPrivateInstances ? fetch : publicFetch;

  const metadata: OAuthMetadata = {
    issuer,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    service_documentation: "https://github.com/Nikospy/vikunja-mcp-apps#readme",
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  } as OAuthMetadata;

  const pending = new Map<string, Pending>();
  const codes = new Map<string, Code>();
  const cimdCache = new Map<string, { client: ClientRecord; expiresAt: number }>();
  const registerLimit = limiter(30, 60 * 60_000);
  const signInLimit = limiter(20, 10 * 60_000);
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, p] of pending) if (p.expiresAt < now) pending.delete(k);
    for (const [k, c] of codes) if (c.expiresAt < now) codes.delete(k);
    for (const [k, c] of cimdCache) if (c.expiresAt < now) cimdCache.delete(k);
  }, 60_000);
  sweep.unref();

  // ---------------------------------------------------------------- clients

  async function clientFromMetadataDocument(clientId: string): Promise<ClientRecord | undefined> {
    const cached = cimdCache.get(clientId);
    if (cached && cached.expiresAt > Date.now()) return cached.client;
    const url = new URL(clientId);
    if (url.protocol !== "https:" && !opts.insecure) return undefined;
    const response = await (opts.insecure ? fetch : publicFetch)(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`client metadata document answered HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > 64_000) throw new Error("client metadata document is too large");
    const doc = JSON.parse(text) as { client_id?: string; client_name?: string; client_uri?: string; redirect_uris?: unknown; token_endpoint_auth_method?: string };
    if (doc.client_id !== clientId) throw new Error("client_id in the document does not match its URL");
    const redirects = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u): u is string => typeof u === "string" && isAllowedRedirect(u)) : [];
    if (!redirects.length) throw new Error("client metadata document has no usable redirect_uris");
    if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== "none") throw new Error("only public clients (token_endpoint_auth_method none) are supported for metadata documents");
    const client: ClientRecord = {
      client_id: clientId,
      client_name: typeof doc.client_name === "string" ? doc.client_name.slice(0, 100) : url.host,
      client_uri: typeof doc.client_uri === "string" ? doc.client_uri : undefined,
      redirect_uris: redirects,
      token_endpoint_auth_method: "none",
      created: Date.now(),
    };
    cimdCache.set(clientId, { client, expiresAt: Date.now() + 10 * 60_000 });
    return client;
  }

  async function findClient(clientId: string | undefined): Promise<ClientRecord | undefined> {
    if (!clientId) return undefined;
    if (/^https?:\/\//i.test(clientId)) {
      try {
        return await clientFromMetadataDocument(clientId);
      } catch (err) {
        logger.warn("client metadata document rejected", { client: clientId, error: (err as Error).message });
        return undefined;
      }
    }
    return store.getClient(clientId);
  }

  /** Client authentication at the token and revocation endpoints. */
  async function authenticateClient(req: Request): Promise<ClientRecord> {
    let id = String(req.body?.client_id ?? "");
    let secret = req.body?.client_secret !== undefined ? String(req.body.client_secret) : undefined;
    const basic = req.headers.authorization?.match(/^Basic\s+(.+)$/i);
    if (basic) {
      const decoded = Buffer.from(basic[1], "base64").toString("utf8");
      const i = decoded.indexOf(":");
      id = decodeURIComponent(decoded.slice(0, i));
      secret = decodeURIComponent(decoded.slice(i + 1));
    }
    const client = await findClient(id);
    if (!client) throw new OAuthError(OAuthErrorCode.InvalidClient, "Unknown client");
    if (client.client_secret_hash) {
      if (!secret || !safeEqual(hash(secret), client.client_secret_hash)) throw new OAuthError(OAuthErrorCode.InvalidClient, "Client authentication failed");
    }
    return client;
  }

  // ---------------------------------------------------------------- per-user Vikunja context

  const clients = new Map<string, VikunjaClient>();

  /** ToolContext for a grant: the user's Vikunja, token and timezone. */
  function contextFor(grantId: string): ToolContext | undefined {
    const grant = store.getGrant(grantId);
    if (!grant) return undefined;
    let client = clients.get(grantId);
    if (!client) {
      const token = store.decrypt(grant.tokenEnc);
      const guarded: typeof fetch = async (input, init) => {
        const response = await instanceFetch(input, init);
        // A revoked Vikunja token: confirm with a cheap call, then drop the grant so the client re-authenticates.
        if (response.status === 401) void confirmRevoked(grantId, grant.vikunjaUrl, token);
        return response;
      };
      client = new VikunjaClient(grant.vikunjaUrl, token, { fetchImpl: guarded });
      if (clients.size > 500) clients.delete(clients.keys().next().value!);
      clients.set(grantId, client);
    }
    return { client, config: { ...config, vikunjaUrl: grant.vikunjaUrl, timezone: grant.timezone || config.timezone } };
  }

  async function confirmRevoked(grantId: string, vikunjaUrl: string, token: string) {
    try {
      const r = await instanceFetch(`${vikunjaUrl}/api/v1/projects?per_page=1`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
      if (r.status === 401) {
        logger.info("Vikunja token revoked, dropping grant", { grant: grantId.slice(0, 6) });
        store.revokeGrant(grantId);
        clients.delete(grantId);
      }
    } catch {
      // network trouble is not revocation
    }
  }

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const record = store.findToken(token, "access");
      if (!record || !store.getGrant(record.grantId)) throw new OAuthError(OAuthErrorCode.InvalidToken, "The access token is invalid or expired");
      store.touchGrant(record.grantId);
      return {
        token,
        clientId: record.clientId,
        scopes: record.scope.split(" ").filter(Boolean),
        expiresAt: Math.floor(record.expiresAt / 1000),
        resource: new URL(record.resource),
        extra: { grantId: record.grantId },
      };
    },
  };

  // ---------------------------------------------------------------- HTTP

  const router: Router = express.Router();
  const form = express.urlencoded({ extended: false, limit: "16kb" });
  const json = express.json({ limit: "64kb" });
  const noStore = (_req: Request, res: Response, next: NextFunction) => {
    res.set({ "Cache-Control": "no-store", Pragma: "no-cache" });
    next();
  };
  // Public endpoints for browser-based clients. No cookies are involved, so any origin is fine.
  const cors = (req: Request, res: Response, next: NextFunction) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" });
    if (req.method === "OPTIONS") return void res.status(204).end();
    next();
  };
  const oauthError = (res: Response, err: unknown) => {
    if (err instanceof OAuthError) {
      res.status(err.code === OAuthErrorCode.InvalidClient ? 401 : 400).json(err.toResponseObject());
      return;
    }
    logger.error("OAuth endpoint failed", { error: (err as Error).message });
    res.status(500).json({ error: "server_error", error_description: "Internal error" });
  };

  router.use("/.well-known", cors);
  router.use(mcpAuthMetadataRouter({ oauthMetadata: metadata, resourceServerUrl: resourceUrl, resourceName: "Vikunja", scopesSupported: [SCOPE] }));
  // Some clients look up the authorization server metadata under the issuer's path or as OpenID configuration.
  router.get(["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server/mcp"], (_req, res) => void res.json(metadata));

  router.options(["/oauth/register", "/oauth/token", "/oauth/revoke"], cors);

  router.post("/oauth/register", cors, json, noStore, (req, res) => {
    const ip = req.ip ?? "?";
    if (!registerLimit(ip)) return void res.status(429).json({ error: "invalid_client_metadata", error_description: "Too many registrations, try again later" });
    if (store.clientCount() > 20_000) store.prune();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const redirects = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!redirects.length || redirects.length > 10 || !redirects.every((u) => typeof u === "string" && isAllowedRedirect(u))) {
      return void res.status(400).json({ error: "invalid_redirect_uri", error_description: "redirect_uris must be https, http on localhost, or an app scheme" });
    }
    const method = String(body.token_endpoint_auth_method ?? "client_secret_basic");
    if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) {
      return void res.status(400).json({ error: "invalid_client_metadata", error_description: `token_endpoint_auth_method ${method} is not supported` });
    }
    const grants = Array.isArray(body.grant_types) ? (body.grant_types as string[]) : ["authorization_code", "refresh_token"];
    if (!grants.includes("authorization_code")) return void res.status(400).json({ error: "invalid_client_metadata", error_description: "authorization_code grant is required" });
    const secret = method === "none" ? undefined : randomToken();
    const client: ClientRecord = {
      client_id: randomToken(18),
      client_secret_hash: secret ? hash(secret) : undefined,
      client_name: typeof body.client_name === "string" ? body.client_name.slice(0, 100) : undefined,
      client_uri: typeof body.client_uri === "string" ? body.client_uri : undefined,
      redirect_uris: redirects as string[],
      token_endpoint_auth_method: method as ClientRecord["token_endpoint_auth_method"],
      created: Date.now(),
    };
    store.addClient(client);
    res.status(201).json({
      client_id: client.client_id,
      client_id_issued_at: Math.floor(client.created / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: client.client_name,
      redirect_uris: client.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      scope: SCOPE,
    });
  });

  function redirectWith(res: Response, redirectUri: string, params: Record<string, string | undefined>) {
    const url = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, iss: issuer })) if (v !== undefined) url.searchParams.set(k, v);
    res.redirect(302, url.toString());
  }

  function sendPage(res: Response, html: string, redirectUri?: string, status = 200) {
    // form-action must allow the final redirect target: browsers apply it to redirects after a form post.
    let target = "";
    if (redirectUri) {
      const u = new URL(redirectUri);
      target = u.protocol === "https:" || u.protocol === "http:" ? ` ${u.origin}` : ` ${u.protocol}`;
    }
    res
      .status(status)
      .set({
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${target}; frame-ancestors 'none'; base-uri 'none'`,
        "X-Frame-Options": "DENY",
        // same-origin, not no-referrer: with no-referrer browsers send "Origin: null" on the form post,
        // which the SDK's DNS-rebinding check rejects. Nothing leaks to the client's redirect target.
        "Referrer-Policy": "same-origin",
        "Cache-Control": "no-store",
      })
      .send(html);
  }

  function page(id: string, p: Pending, extra: { error?: string; username?: string; instance?: string; tokenOpen?: boolean } = {}) {
    return renderSignIn({
      pendingId: id,
      fixedInstance: opts.fixedInstance,
      instance: p.totp?.instance ?? extra.instance ?? "",
      clientName: p.client.client_name || new URL(p.redirectUri).host,
      redirectHost: new URL(p.redirectUri).protocol.startsWith("http") ? new URL(p.redirectUri).host : new URL(p.redirectUri).protocol.replace(/:$/, " app"),
      username: p.totp?.username ?? extra.username ?? "",
      error: extra.error ?? "",
      needTotp: Boolean(p.totp),
      tokenOpen: Boolean(extra.tokenOpen),
    });
  }

  router.get("/oauth/authorize", async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const client = await findClient(q.client_id);
    if (!client) return sendPage(res, renderMessage("Unknown application", "This sign-in link comes from an application this server does not know. Start the connection again from your assistant."), undefined, 400);
    const redirectUri = q.redirect_uri ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : undefined);
    if (!redirectUri || !client.redirect_uris.some((r) => redirectMatches(r, redirectUri))) {
      return sendPage(res, renderMessage("Invalid sign-in link", "The return address of this sign-in link is not registered for the application."), undefined, 400);
    }
    if (q.response_type !== "code") return redirectWith(res, redirectUri, { error: "unsupported_response_type", state: q.state });
    if (!q.code_challenge || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge)) {
      return redirectWith(res, redirectUri, { error: "invalid_request", error_description: "PKCE with code_challenge_method=S256 is required", state: q.state });
    }
    if (q.resource && !sameResource(q.resource, resource)) {
      return redirectWith(res, redirectUri, { error: "invalid_target", error_description: `resource must be ${resource}`, state: q.state });
    }
    const id = randomToken(18);
    if (pending.size > 10_000) pending.delete(pending.keys().next().value!);
    const p: Pending = { client, redirectUri, state: q.state, codeChallenge: q.code_challenge, resource, scope: SCOPE, expiresAt: Date.now() + PENDING_TTL, attempts: 0 };
    pending.set(id, p);
    sendPage(res, page(id, p), redirectUri);
  });

  router.post("/oauth/authorize", form, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, string | undefined>;
    const id = body.pending ?? "";
    const p = pending.get(id);
    if (!p || p.expiresAt < Date.now()) {
      return sendPage(res, renderMessage("Sign-in expired", "This sign-in page has expired. Start the connection again from your assistant."), undefined, 400);
    }
    if (body.action === "deny") {
      pending.delete(id);
      return redirectWith(res, p.redirectUri, { error: "access_denied", error_description: "The user cancelled the sign-in", state: p.state });
    }
    const method = body.method;
    if (!signInLimit(req.ip ?? "?") || ++p.attempts > 10) {
      pending.delete(id);
      return sendPage(res, renderMessage("Too many attempts", "Wait a few minutes, then start the connection again from your assistant."), undefined, 429);
    }

    let instance = opts.fixedInstance ?? "";
    let signedIn: SignedIn;
    try {
      if (method === "totp") {
        if (!p.totp) throw new VikunjaLoginError("Enter your user name and password first.", "credentials");
        instance = p.totp.instance;
        signedIn = await signInWithPassword(instance, { username: p.totp.username, password: store.decrypt(p.totp.passwordEnc), totp: body.totp ?? "" }, instanceFetch);
      } else {
        if (!opts.fixedInstance) {
          instance = normalizeInstanceUrl(body.instance ?? "");
          await probeInstance(instance, instanceFetch);
        }
        signedIn =
          method === "token"
            ? await signInWithToken(instance, body.api_token ?? "", instanceFetch)
            : await signInWithPassword(instance, { username: body.username ?? "", password: body.password ?? "" }, instanceFetch);
      }
    } catch (err) {
      if (!(err instanceof VikunjaLoginError)) {
        logger.error("Vikunja sign-in failed", { error: (err as Error).message });
        return sendPage(res, page(id, p, { error: "Something went wrong while signing in. Try again.", username: body.username, instance: body.instance }), p.redirectUri, 500);
      }
      if (err.kind === "totp" && method === "password") {
        p.totp = { instance, username: (body.username ?? "").trim(), passwordEnc: store.encrypt(body.password ?? "") };
        p.expiresAt = Math.min(p.expiresAt, Date.now() + 5 * 60_000);
      }
      if (err.kind === "credentials" && method === "totp") p.totp = undefined;
      return sendPage(
        res,
        page(id, p, { error: err.kind === "totp" && method === "password" ? "" : err.message, username: body.username, instance: body.instance, tokenOpen: method === "token" || err.kind === "external" }),
        p.redirectUri,
        400,
      );
    }

    pending.delete(id);
    // Reconnecting replaces the previous grant and, when we can, deletes its Vikunja token.
    const previous = store.findGrant(p.client.client_id, instance, signedIn.identity.id);
    if (previous) {
      if (signedIn.jwt && previous.vikunjaTokenId) await deleteToken(instance, signedIn.jwt, previous.vikunjaTokenId, instanceFetch);
      store.revokeGrant(previous.id);
      clients.delete(previous.id);
    }
    const grantId = randomToken(18);
    store.addGrant({
      id: grantId,
      clientId: p.client.client_id,
      vikunjaUrl: instance,
      tokenEnc: store.encrypt(signedIn.token),
      vikunjaTokenId: signedIn.tokenId,
      user: { id: signedIn.identity.id, username: signedIn.identity.username, name: signedIn.identity.name },
      timezone: signedIn.identity.timezone,
      created: Date.now(),
      lastUsed: Date.now(),
    });
    const code = randomBytes(32).toString("base64url");
    codes.set(hash(code), { grantId, clientId: p.client.client_id, redirectUri: p.redirectUri, codeChallenge: p.codeChallenge, resource: p.resource, scope: p.scope, expiresAt: Date.now() + CODE_TTL, used: false });
    logger.info("OAuth grant created", { client: p.client.client_name ?? p.client.client_id.slice(0, 8), instance: new URL(instance).host });
    redirectWith(res, p.redirectUri, { code, state: p.state });
  });

  router.post("/oauth/token", cors, form, json, noStore, async (req, res) => {
    try {
      const client = await authenticateClient(req);
      const body = (req.body ?? {}) as Record<string, string | undefined>;
      if (body.grant_type === "authorization_code") {
        const key = hash(body.code ?? "");
        const code = codes.get(key);
        if (!code || code.expiresAt < Date.now()) throw new OAuthError(OAuthErrorCode.InvalidGrant, "The authorization code is invalid or expired");
        if (code.used) {
          // A second use of a code: whoever holds the first tokens may not be the user.
          store.revokeGrant(code.grantId);
          throw new OAuthError(OAuthErrorCode.InvalidGrant, "The authorization code was already used");
        }
        code.used = true;
        if (code.clientId !== client.client_id) throw new OAuthError(OAuthErrorCode.InvalidGrant, "The code was issued to another client");
        if (body.redirect_uri !== undefined && body.redirect_uri !== code.redirectUri) throw new OAuthError(OAuthErrorCode.InvalidGrant, "redirect_uri does not match");
        const verifierValue = body.code_verifier ?? "";
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifierValue) || s256(verifierValue) !== code.codeChallenge) throw new OAuthError(OAuthErrorCode.InvalidGrant, "PKCE verification failed");
        if (body.resource && !sameResource(body.resource, code.resource)) throw new OAuthError("invalid_target", `resource must be ${code.resource}`);
        if (!store.getGrant(code.grantId)) throw new OAuthError(OAuthErrorCode.InvalidGrant, "The grant was revoked");
        const t = store.issueTokens(code.grantId, client.client_id, code.resource, code.scope, accessTtl, refreshTtl);
        return void res.json({ access_token: t.access, token_type: "Bearer", expires_in: t.expiresIn, refresh_token: t.refresh, scope: code.scope });
      }
      if (body.grant_type === "refresh_token") {
        const token = body.refresh_token ?? "";
        const record = store.findToken(token, "refresh");
        if (!record) {
          const stolen = store.wasRotated(token);
          if (stolen) {
            logger.warn("Refresh token reuse, revoking grant", { grant: stolen.slice(0, 6) });
            store.revokeGrant(stolen);
          }
          throw new OAuthError(OAuthErrorCode.InvalidGrant, "The refresh token is invalid or expired");
        }
        if (record.clientId !== client.client_id) throw new OAuthError(OAuthErrorCode.InvalidGrant, "The refresh token was issued to another client");
        if (!store.getGrant(record.grantId)) throw new OAuthError(OAuthErrorCode.InvalidGrant, "The grant was revoked");
        store.rotateRefresh(token);
        const t = store.issueTokens(record.grantId, client.client_id, record.resource, record.scope, accessTtl, refreshTtl);
        return void res.json({ access_token: t.access, token_type: "Bearer", expires_in: t.expiresIn, refresh_token: t.refresh, scope: record.scope });
      }
      throw new OAuthError(OAuthErrorCode.UnsupportedGrantType, "Use authorization_code or refresh_token");
    } catch (err) {
      oauthError(res, err);
    }
  });

  router.post("/oauth/revoke", cors, form, json, noStore, async (req, res) => {
    try {
      await authenticateClient(req);
      const token = String(req.body?.token ?? "");
      if (token) store.revokeToken(token);
      res.status(200).end();
    } catch (err) {
      oauthError(res, err);
    }
  });

  return { router, verifier, metadata, resourceUrl, contextFor };
}
