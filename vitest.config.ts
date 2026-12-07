import { configDefaults, defineConfig } from "vitest/config";
import { prepareTestProcessEnvironment } from "./services/test-fixtures/environment.js";

prepareTestProcessEnvironment();

export default defineConfig({
  test: {
    include: [
      "services/**/*.{test,spec}.{ts,tsx}",
      "packages/**/*.{test,spec}.{ts,tsx}",
      "cli/**/*.{test,spec}.{ts,tsx}",
      "computer-use-helper/**/*.{test,spec}.ts",
      "electron/**/*.test.ts",
      "scripts/**/*.test.ts",
    ],
    fileParallelism: false,
    setupFiles: ["./services/test-fixtures/setup.ts"],
    env: {
      NODE_ENV: "test",
      SYNAX_AGENT_SESSION_IN_PROCESS: "1",
      
      
      SYNAX_VERSION_HISTORY: "legacy",
    },
    exclude: [
      ...configDefaults.exclude,
      "**/.claude/worktrees/**",
      "services/local-node/skills/builtin/poteto-mode/scripts/**",
      "services/local-node/skills/builtin/statechart/scripts/**",
    ],
  },
});
