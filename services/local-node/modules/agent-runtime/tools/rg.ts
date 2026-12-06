import * as z from "zod/v4";
import type { RegisteredTool } from "../contracts.js";
import { grepSearchTool } from "./grep-search.js";

const SEARCH_LIMIT_CAP = 200;
const SEARCH_CONTEXT_LINES_CAP = 5;


const rgArgsSchema = z.object({
  timeoutMs: z.number().int().min(100).max(120_000).optional(),
  includeIgnored: z.boolean().optional(),
  query: z
    .string()
    .min(1)
    .describe(
      "Text or regex pattern to search for. Fixed-string unless regex=true. Leading hyphens are passed as pattern text, not CLI options.",
    ),
  path: z
    .string()
    .min(1)
    .optional()
    .describe(
      "File or directory to search under (default: workspace root).",
    ),
  limit: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Requested maximum results (default 50, effective cap 200)."),
  caseSensitive: z
    .boolean()
    .optional()
    .describe("Case-sensitive search (default false)."),
  regex: z
    .boolean()
    .optional()
    .describe(
      "Treat query as regex (default false = fixed-string); set it for ( ) | [ ] . * ? + patterns.",
    ),
  filePattern: z
    .string()
    .optional()
    .describe('Include glob, e.g. "*.ts" or "src/**/*.tsx".'),
  excludePattern: z
    .string()
    .optional()
    .describe('Exclude glob, e.g. "*.test.ts" or "node_modules".'),
  contextLines: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Requested context lines around each match (default 0, effective cap 5)."),
  wordBoundary: z
    .boolean()
    .optional()
    .describe("Match whole words only (default false)."),
  multiline: z
    .boolean()
    .optional()
    .describe("Enable multiline matching (default false)."),
});

export const rgTool: RegisteredTool = {
  id: "rg",
  label: "rg",
  description:
    "Search workspace text as literal or regex patterns using Synax's bundled ripgrep, with grep and Node.js compatibility fallbacks. Matching is fixed-string unless regex=true, and case-insensitive unless caseSensitive=true.",
  category: "read",
  mutability: "read",
  resumeBehavior: "auto",
  internalGate: "none",
  progressiveDetails:
    'Accepts { query: string, path?: string, limit?: number, caseSensitive?: boolean, regex?: boolean, filePattern?: string, excludePattern?: string, contextLines?: number, wordBoundary?: boolean, multiline?: boolean }. query is required. Searching text and listing files are separate tools: use file.glob to find files by name and file.list to inspect one directory. Examples: { "query": "Dialog", "path": "client/src/react/components/ui" }; { "query": "(?:--color|--bg|:root)", "regex": true, "filePattern": "*.css" }; { "query": "resolveWorkspacePath", "wordBoundary": true, "contextLines": 2, "filePattern": "*.ts", "excludePattern": "*.test.ts" }. Pitfalls: set regex=true for ( ) | [ ] . * ? + alternations or character classes, otherwise the query is matched literally and reports no hits; put file filters in filePattern/excludePattern and the search base in path instead of encoding them in the query. limit defaults to 50 with an effective cap of 200; contextLines defaults to 0 with an effective cap of 5; both clamp instead of failing. Leading hyphens are safely passed as patterns. Match and context previews are capped at 240 characters; previewMetadata/contextBeforeMetadata/contextAfterMetadata report truncated and originalLength. Use file.read for complete current text before patching a truncated preview.',
  inputSchema: rgArgsSchema,
  getPattern: (args) => (args as { query?: string } | null)?.query,
  execute(input) {
    const args = input.args as {
      query: string;
      limit?: number;
      contextLines?: number;
      [key: string]: unknown;
    };
    
    const effectiveLimit = Math.min(args.limit ?? 50, SEARCH_LIMIT_CAP);
    const effectiveContextLines = Math.min(
      args.contextLines ?? 0,
      SEARCH_CONTEXT_LINES_CAP,
    );
    return Promise.resolve(grepSearchTool.execute({
      ...input,
      args: { ...args, limit: effectiveLimit, contextLines: effectiveContextLines },
    })).then((execution) => ({
      ...execution,
      result: {
        ...(execution.result as Record<string, unknown>),
        effectiveLimit,
        effectiveContextLines,
      },
    }));
  },
};
