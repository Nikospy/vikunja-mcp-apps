import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose root is the UI folder.
export default defineConfig({
  root: ".",
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    testTimeout: 20000,
  },
});
