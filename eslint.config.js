import js from "@eslint/js";
import tseslint from "typescript-eslint";

const nodeGlobals = {
  AbortController: "readonly",
  AbortSignal: "readonly",
  Blob: "readonly",
  Buffer: "readonly",
  FormData: "readonly",
  Headers: "readonly",
  Request: "readonly",
  Response: "readonly",
  __dirname: "readonly",
  __filename: "readonly",
  clearImmediate: "readonly",
  clearInterval: "readonly",
  clearTimeout: "readonly",
  console: "readonly",
  fetch: "readonly",
  module: "readonly",
  performance: "readonly",
  process: "readonly",
  queueMicrotask: "readonly",
  require: "readonly",
  setImmediate: "readonly",
  setInterval: "readonly",
  setTimeout: "readonly",
  structuredClone: "readonly",
  URL: "readonly",
  URLSearchParams: "readonly",
  WebSocket: "readonly",
};

const browserGlobals = {
  CustomEvent: "readonly",
  Document: "readonly",
  Element: "readonly",
  Event: "readonly",
  EventTarget: "readonly",
  HTMLElement: "readonly",
  IntersectionObserver: "readonly",
  MutationObserver: "readonly",
  Node: "readonly",
  ResizeObserver: "readonly",
  TextDecoder: "readonly",
  TextEncoder: "readonly",
  cancelAnimationFrame: "readonly",
  crypto: "readonly",
  document: "readonly",
  getComputedStyle: "readonly",
  history: "readonly",
  indexedDB: "readonly",
  localStorage: "readonly",
  location: "readonly",
  matchMedia: "readonly",
  navigator: "readonly",
  requestAnimationFrame: "readonly",
  sessionStorage: "readonly",
  window: "readonly",
};

export default tseslint.config(
  {
    ignores: [
      "client/dist/**",
      "dist/**",
      "server-dist/**",
      "synax-computer-use-dist/**",
      "out/**",
      "tmp/**",
      "node_modules/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{cjs,cts,mjs,mts,js,jsx,ts,tsx}"],
    languageOptions: {
      globals: nodeGlobals,
    },
  },
  {
    files: ["**/*.{cjs,cts}"],
    languageOptions: {
      sourceType: "commonjs",
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  
  {
    files: ["client/src/**/*.{js,jsx,ts,tsx}"],
    
    ignores: ["**/*.test.*", "**/__tests__/**"],
    languageOptions: {
      globals: {
        ...nodeGlobals,
        ...browserGlobals,
      },
    },
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='useEffect']",
          message:
            "禁止 useEffect：外部状态用 useSyncExternalStore，DOM 资源用 ref callback，数据用 resource + use()。见 AGENTS.md「React 客户端开发守则」。",
        },
        {
          selector: "CallExpression[callee.name='useLayoutEffect']",
          message:
            "禁止 useLayoutEffect：布局测量与滚动跟随改用 ResizeObserver + 共享 rAF ticker。见 AGENTS.md「React 客户端开发守则」。",
        },
        {
          selector:
            "CallExpression[callee.object.name='React'][callee.property.name='useEffect']",
          message: "禁止 React.useEffect，规则同 useEffect。",
        },
        {
          selector:
            "CallExpression[callee.object.name='React'][callee.property.name='useLayoutEffect']",
          message: "禁止 React.useLayoutEffect，规则同 useLayoutEffect。",
        },
      ],
    },
  },
  {
    rules: {
      
      
      "@typescript-eslint/no-explicit-any": "warn",
      
      
      "@typescript-eslint/no-unused-expressions": "off",
      "@typescript-eslint/no-unsafe-function-type": "off",
      "no-constant-binary-expression": "off",
      "no-constant-condition": "off",
      "no-control-regex": "off",
      "no-empty": "off",
      "no-irregular-whitespace": "off",
      "no-unsafe-finally": "off",
      "no-useless-assignment": "off",
      "no-useless-escape": "off",
      "preserve-caught-error": "off",
      "require-yield": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
    },
  },
);
