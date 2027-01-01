import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  server: { fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] } },
  test: {
    setupFiles: ["vitest.setup.ts"],
    include: [
      "src/**/__tests__/**/*.test.ts",
      "../packages/plugin-api/__tests__/**/*.test.ts",
      "../packages/powerline-viewer/src/**/__tests__/**/*.test.ts",
      "../packages/powerline-core/src/**/__tests__/**/*.test.ts",
      "../packages/contracts-native/src/**/__tests__/**/*.test.ts",
      "../packages/gim-primitives/src/**/__tests__/**/*.test.ts",
    ],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      reportsDirectory: "../output/coverage/app",
      include: ["src/**/*.ts"],
      exclude: ["src/**/__tests__/**", "src/**/*.d.ts"],
    },
  },
});
