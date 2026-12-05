import type { Config } from "./config.js";
import type { VikunjaClient } from "./vikunja/client.js";

/** What every tool module receives. One context per process; the client caches lookups. */
export interface ToolContext {
  client: VikunjaClient;
  config: Config;
}
