#!/usr/bin/env node
/**
 * Entry point.
 *   vikunja-mcp-apps            stdio (for Claude Desktop, Claude Code, VS Code, …)
 *   vikunja-mcp-apps --http     Streamable HTTP on HOST:PORT/mcp (for remote connectors)
 * TRANSPORT=http in the environment selects HTTP as well (used by the Docker image).
 */
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { startHttp } from "./http.js";
import { logger, setLogLevel } from "./logger.js";
import { createServer } from "./server.js";
import { VikunjaClient } from "./vikunja/client.js";
import { VERSION } from "./version.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`vikunja-mcp-apps ${VERSION}

Usage: vikunja-mcp-apps [--http]

Environment:
  VIKUNJA_URL       Vikunja base URL, e.g. https://vikunja.example.com   (required)
  VIKUNJA_TOKEN     Vikunja API token                                      (required)
  TIMEZONE          IANA zone for "today" and date-only input (default: system)
  MCP_AUTH_TOKEN    Bearer token required by the HTTP transport
  HOST, PORT        HTTP bind address (default 127.0.0.1:3000)
  ALLOWED_HOSTS     Comma-separated Host header allow-list for HTTP
  PUBLIC_URL        Public URL of /mcp, used for the Claude view domain
  CORS_ORIGINS      Comma-separated origins allowed to call /mcp from a browser (* = any)
  LOG_LEVEL         debug | info | warn | error
`);
    return;
  }

  const config = loadConfig();
  setLogLevel(config.logLevel);
  const client = new VikunjaClient(config.vikunjaUrl, config.vikunjaToken);
  const ctx = { client, config };

  const http = args.includes("--http") || process.env.TRANSPORT === "http";
  if (http) {
    await startHttp(ctx);
    return;
  }
  const server = createServer(ctx);
  await server.connect(new StdioServerTransport());
  logger.info("vikunja-mcp-apps running on stdio", { vikunja: config.vikunjaUrl });
}

main().catch((err) => {
  logger.error("Fatal", { error: (err as Error).message });
  process.exit(1);
});
