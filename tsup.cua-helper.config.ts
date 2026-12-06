import { defineConfig } from "tsup";










export default defineConfig({
  entry: { "computer-use-helper": "computer-use-helper/main.ts" },
  format: ["cjs"],
  outDir: "synax-computer-use-dist",
  clean: false,
  dts: false,
  platform: "node",
  target: "node22",
  splitting: false,
  noExternal: [/^(?!@trycua\/|@ubjs\/)/],
  external: ["@trycua/cua-driver", /^@trycua\//, /^@ubjs\//],
  removeNodeProtocol: false,
});
