import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose root is the UI folder.
export default defineConfig({
  root: ".",
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    testTimeout: 20000,
    // Live-Vikunja suites write to one test instance; SQLite there answers 500 to concurrent writes.
    fileParallelism: !(process.env.RUN_INTEGRATION === "1" || process.env.RUN_OAUTH === "1"),
  },
});
