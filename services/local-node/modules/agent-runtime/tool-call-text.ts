

















const PIPE = "[｜|]";
const DSML_CALLS = new RegExp(`<${PIPE}{2}DSML${PIPE}{2}\\s*calls>`, "u");
const DSML_INVOKE = new RegExp(
  `<${PIPE}{2}DSML${PIPE}{2}\\s*invoke\\s+name=`,
  "u",
);
const LEGACY_TOOL_CALL = new RegExp(
  `<${PIPE}tool▁calls▁begin${PIPE}>`,
  "u",
);
const FENCED_INVOKE = /```[a-z-]*[ \t]*\r?\n[ \t]*<?invoke\s+name=/iu;

export type ToolCallTextMarker = "dsml" | "legacy" | "invoke";

export interface ToolCallTextArtifact {
  
  marker: ToolCallTextMarker;
  
  excerpt: string;
}

const EXCERPT_CHARS = 120;






const MARKER_WINDOW_CHARS = 200;

const HEAD_CHARS = MARKER_WINDOW_CHARS + 32;








export function detectToolCallTextArtifact(
  text: string | null | undefined,
): ToolCallTextArtifact | null {
  if (typeof text !== "string") return null;
  
  const head = text
    .slice(0, HEAD_CHARS)
    .trimStart()
    .slice(0, MARKER_WINDOW_CHARS);
  if (!head) return null;
  const marker: ToolCallTextMarker | null =
    DSML_CALLS.test(head) || DSML_INVOKE.test(head)
      ? "dsml"
      : LEGACY_TOOL_CALL.test(head)
        ? "legacy"
        : FENCED_INVOKE.test(head)
          ? "invoke"
          : null;
  if (!marker) return null;
  return { marker, excerpt: head.slice(0, EXCERPT_CHARS) };
}
