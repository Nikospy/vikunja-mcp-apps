/**
 * Runtime configuration, read once from environment variables.
 *
 * Three ways to run:
 * - stdio, or HTTP with one shared account: VIKUNJA_URL + VIKUNJA_TOKEN (+ MCP_AUTH_TOKEN for HTTP).
 * - HTTP with OAuth for one Vikunja: PUBLIC_URL + VIKUNJA_URL. Each user signs in to that Vikunja.
 * - HTTP with OAuth for any Vikunja: PUBLIC_URL only. Users enter their Vikunja address when signing in.
 */

export interface Config {
  vikunjaUrl: string;
  vikunjaToken: string;
  /** Bearer token clients must send to the HTTP transport. Empty = no auth (local use only). */
  authToken: string;
  port: number;
  host: string;
  /** Hostnames accepted in the Host header (DNS rebinding protection). Empty = any. */
  allowedHosts: string[];
  /** IANA timezone used for "today", "this week" and date-only inputs. */
  timezone: string;
  /** Public URL of the MCP endpoint, used to compute the Claude widget domain. Optional. */
  publicUrl: string;
  logLevel: "debug" | "info" | "warn" | "error";
  oauth: {
    /** On when PUBLIC_URL is set, unless OAUTH=off. */
    enabled: boolean;
    /** Where grants and the encryption key are kept. */
    dataDir: string;
    /** Encryption secret for stored Vikunja tokens. Empty: a key file is generated in dataDir. */
    secret: string;
    /** Multi-instance mode: allow Vikunja addresses on private networks. */
    allowPrivateInstances: boolean;
    /** Local testing only: http issuer and client metadata URLs. */
    insecure: boolean;
  };
}

/** What is missing for a transport, as human-readable lines. Empty = ready. */
export function configProblems(config: Config, transport: "stdio" | "http"): string[] {
  if (transport === "stdio" || !config.oauth.enabled) {
    return [
      !config.vikunjaUrl && "VIKUNJA_URL (e.g. https://vikunja.example.com)",
      !config.vikunjaToken && "VIKUNJA_TOKEN (Vikunja → Settings → API Tokens)",
    ].filter((x): x is string => Boolean(x)).map((x) => `Missing ${x}${transport === "http" ? ", or set PUBLIC_URL to let users sign in with OAuth" : ""}`);
  }
  const problems: string[] = [];
  if (!/^https?:\/\//.test(config.publicUrl)) problems.push("PUBLIC_URL must be the full URL of the /mcp endpoint, e.g. https://mcp.example.com/mcp");
  else if (!config.publicUrl.startsWith("https://") && !config.oauth.insecure) problems.push("PUBLIC_URL must use https for OAuth");
  else if (!/\/mcp\/?$/.test(new URL(config.publicUrl).pathname)) problems.push("PUBLIC_URL must end with /mcp, e.g. https://mcp.example.com/mcp");
  return problems;
}

function clean(value: string | undefined): string {
  return (value ?? "").trim().replace(/^["']|["']$/g, "");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const vikunjaUrl = clean(env.VIKUNJA_URL).replace(/\/+$/, "").replace(/\/api\/v[12]$/, "");
  const vikunjaToken = clean(env.VIKUNJA_TOKEN);
  const publicUrl = clean(env.PUBLIC_URL);

  const logLevel = clean(env.LOG_LEVEL) || "info";
  return {
    vikunjaUrl,
    vikunjaToken,
    authToken: clean(env.MCP_AUTH_TOKEN),
    port: Number(clean(env.PORT)) || 3000,
    host: clean(env.HOST) || "127.0.0.1",
    allowedHosts: clean(env.ALLOWED_HOSTS)
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean),
    timezone: clean(env.TIMEZONE) || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    publicUrl,
    logLevel: (["debug", "info", "warn", "error"].includes(logLevel) ? logLevel : "info") as Config["logLevel"],
    oauth: {
      enabled: Boolean(publicUrl) && clean(env.OAUTH).toLowerCase() !== "off",
      dataDir: clean(env.DATA_DIR) || "./data",
      secret: clean(env.OAUTH_SECRET),
      allowPrivateInstances: clean(env.VIKUNJA_ALLOW_PRIVATE) === "true",
      insecure: clean(env.MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL) === "true",
    },
  };
}
