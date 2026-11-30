import policy from "./coverage-policy.json";
import { defineConfig } from "vitest/config";
export default defineConfig({
  resolve: { conditions: ["gim-source"] },
  test: {
    ...(process.env.CI
      ? {
          reporters: ["default", "junit"],
          outputFile: { junit: "../../output/test-results/sdk.xml" },
        }
      : {}),
    environment: "node",
    globals: true,
    include: ["src/**/__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "json-summary", "json", "html"],
      reportsDirectory: "../../output/coverage/sdk",
      include: ["src/**/*.ts"],
      exclude: ["src/**/__tests__/**", "src/**/*.d.ts"],
      thresholds:
        process.versions.node.split(".")[0] !== "22"
          ? undefined
          : Object.fromEntries(
              Object.entries(policy).map(([domain, thresholds]) => [
                `src/${domain}/**`,
                thresholds,
              ]),
            ),
    },
    poolOptions: { forks: { minForks: 1, maxForks: 2 } },
  },
});
