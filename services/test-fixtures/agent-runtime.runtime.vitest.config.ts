import { defineConfig } from "vitest/config";
import full from "./agent-runtime.vitest.config.js";
import { classifyAgentRuntimeTests } from "./agent-runtime-tier.js";





export default defineConfig({
  ...full,
  test: {
    ...full.test,
    include: classifyAgentRuntimeTests().runtime,
  },
});
