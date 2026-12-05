/**
 * Runtime configuration, read once from environment variables.
 * Only VIKUNJA_URL and VIKUNJA_TOKEN are required.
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
}

function clean(value: string | undefined): string {
  return (value ?? "").trim().replace(/^["']|["']$/g, "");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const vikunjaUrl = clean(env.VIKUNJA_URL).replace(/\/+$/, "").replace(/\/api\/v[12]$/, "");
  const vikunjaToken = clean(env.VIKUNJA_TOKEN);
  const missing = [
    !vikunjaUrl && "VIKUNJA_URL (e.g. https://vikunja.example.com)",
    !vikunjaToken && "VIKUNJA_TOKEN (Vikunja → Settings → API Tokens)",
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }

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
    publicUrl: clean(env.PUBLIC_URL),
    logLevel: (["debug", "info", "warn", "error"].includes(logLevel) ? logLevel : "info") as Config["logLevel"],
  };
}
