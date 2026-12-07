import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    server: "services/local-node/entrypoints/http-server.ts",
    "services/cloud-node/server": "services/cloud-node/server.ts",
    cli: "cli/index.ts",
    "workers/code-mode": "services/local-node/modules/agent-runtime/code-mode/worker.mjs",
    
    "workers/browser-mcp": "services/mcp/browser/server.ts",
    "workers/tool-host": "services/tool-host/main.ts",
  },
  format: ["cjs"],
  outDir: "server-dist",
  clean: false,
  dts: false,
  platform: "node",
  target: "node22",
  
  define: { "import.meta.url": "undefined" },
  splitting: false,
  
  noExternal: [
    /^(?!(?:pdfjs-dist|@napi-rs\/canvas|playwright-core|node-pty|trash|@vscode\/ripgrep-universal)(?:\/|$)).*/,
  ],
  external: [
    "pdfjs-dist",
    "pdfjs-dist/*",
    "@napi-rs/canvas",
    "node-pty",
    "playwright-core",
    "trash",
    "@vscode/ripgrep-universal",
  ],
  removeNodeProtocol: false,
});
