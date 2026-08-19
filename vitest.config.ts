import { defineConfig } from "vitest/config";

// The engine has no framework and no native deps, so the tests need no aliases,
// no setup file and no DOM — they run against the real source in plain Node.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
