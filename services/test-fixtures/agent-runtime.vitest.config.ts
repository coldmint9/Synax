import { defineConfig } from "vitest/config";
import base from "../../vitest.config.js";
import RuntimeTestProgress from "./runtime-test-progress.js";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["services/local-node/modules/agent-runtime/**/*.{test,spec}.{ts,tsx}"],
    
    
    pool: "forks",
    fileParallelism: true,
    maxWorkers: 4,
    reporters: ["default", new RuntimeTestProgress(), "hanging-process"],
  },
});
