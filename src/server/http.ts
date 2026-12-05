/**
 * Streamable HTTP transport, stateless: a fresh McpServer per request, one shared
 * ToolContext (and so one Vikunja lookup cache) per process.
 */
import { timingSafeEqual } from "node:crypto";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import type { NextFunction, Request, Response } from "express";
import { loadUiHtml } from "./apps/register.js";
import type { ToolContext } from "./context.js";
import { logger } from "./logger.js";
import { createServer } from "./server.js";
import { VERSION } from "./version.js";

function sameToken(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export async function startHttp(ctx: ToolContext) {
  const { config } = ctx;
  const html = loadUiHtml();
  const app = createMcpExpressApp({
    host: config.host,
    ...(config.allowedHosts.length ? { allowedHosts: config.allowedHosts } : {}),
  });

  // CORS for browser-based clients (MCP Inspector, web hosts). Off unless CORS_ORIGINS is set.
  const corsOrigins = (process.env.CORS_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  if (corsOrigins.length) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      const origin = req.headers.origin;
      if (origin && (corsOrigins.includes("*") || corsOrigins.includes(origin))) {
        res.setHeader("Access-Control-Allow-Origin", corsOrigins.includes("*") ? "*" : origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID");
        res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, Mcp-Protocol-Version");
      }
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
      next();
    });
  }

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", name: "vikunja-mcp-apps", version: VERSION });
  });

  /**
   * Auth: `Authorization: Bearer <MCP_AUTH_TOKEN>`. Clients that cannot send headers may
   * use /mcp/<token> instead when ALLOW_TOKEN_IN_PATH=true (the token then appears in
   * proxy logs, so prefer the header).
   */
  const allowPathToken = process.env.ALLOW_TOKEN_IN_PATH === "true";
  const auth = (req: Request, res: Response, next: NextFunction) => {
    if (!config.authToken) return next();
    const header = req.headers.authorization ?? "";
    const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const pathToken = allowPathToken ? String(req.params.token ?? "") : "";
    if ((bearer && sameToken(bearer, config.authToken)) || (pathToken && sameToken(pathToken, config.authToken))) return next();
    res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
  };

  const handle = async (req: Request, res: Response) => {
    const server = createServer(ctx, html);
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error("MCP request failed", { error: (err as Error).message });
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  };

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server)" }, id: null });
  };

  app.post("/mcp", auth, handle);
  app.get("/mcp", auth, methodNotAllowed);
  app.delete("/mcp", auth, methodNotAllowed);
  if (allowPathToken) {
    app.post("/mcp/:token", auth, handle);
    app.get("/mcp/:token", auth, methodNotAllowed);
  }

  await new Promise<void>((resolve) => {
    app.listen(config.port, config.host, () => resolve());
  });
  logger.info("vikunja-mcp-apps listening", {
    url: `http://${config.host}:${config.port}/mcp`,
    auth: config.authToken ? "bearer" : "none",
    vikunja: config.vikunjaUrl,
  });
  if (!config.authToken && !["127.0.0.1", "localhost", "::1"].includes(config.host)) {
    logger.warn("MCP_AUTH_TOKEN is not set while listening on a public interface: anyone who can reach this port can use your Vikunja account.");
  }
}
