








import * as z from "zod/v4";
import type { RegisteredTool } from "../contracts.js";
import { applyFileEdits } from "./edit-apply.js";

const exactEditSchema = z.object({
  old_string: z
    .string()
    .min(1)
    .describe("Exact current source text to replace, including indentation and line endings. It must occur once unless replace_all is true."),
  new_string: z
    .string()
    .describe("Replacement text. May be empty to delete old_string."),
  replace_all: z
    .boolean()
    .optional()
    .describe("Replace every occurrence of old_string. Defaults to false, which rejects zero or multiple matches."),
});

const TOOL_DETAILS =
  "Copy old_string from the current text returned by file.read. Matching is literal: no regex and no $ expansion. Whitespace, indentation and line endings are part of the match. Without replace_all, zero matches and multiple matches both fail, so widen old_string with neighbouring lines until it is unique. new_string may be empty to delete. An edit that would leave the file unchanged is rejected. Use file.write to create or fully rewrite a file, and check the returned error code instead of retrying unchanged.";

const READ_PRECONDITION = "after calling file.read on that path in this session and receiving its result";

export const editTool: RegisteredTool = {
  id: "file.edit",
  label: "Edit File",
  description:
    `Replace one exact string in an existing file ${READ_PRECONDITION}.`,
  category: "write",
  internalGate: "write",
  mutability: "write",
  resumeBehavior: "wait_permission",
  progressiveDetails: TOOL_DETAILS,
  inputSchema: z.object({
    file_path: z
      .string()
      .min(1)
      .describe("Existing file path relative to the workspace, or an absolute path in a workspace directory."),
    old_string: z
      .string()
      .min(1)
      .describe("Exact current source text; it must occur once unless replace_all is true."),
    new_string: z
      .string()
      .describe("Replacement text; may be empty to delete old_string."),
    replace_all: z
      .boolean()
      .optional()
      .describe("Replace every occurrence. Defaults to false, which rejects zero or multiple matches."),
  }),
  getPattern(args) {
    return typeof args === "object" && args && "file_path" in args &&
      typeof (args as { file_path?: unknown }).file_path === "string"
      ? (args as { file_path: string }).file_path
      : undefined;
  },
  async execute(input) {
    const args = input.args as {
      file_path: string;
      old_string: string;
      new_string: string;
      replace_all?: boolean;
    };
    return applyFileEdits(input, args.file_path, [{
      oldString: args.old_string,
      newString: args.new_string,
      replaceAll: args.replace_all === true,
    }]);
  },
};

export const multiEditTool: RegisteredTool = {
  id: "file.multi_edit",
  label: "Multi Edit File",
  description:
    `Atomically apply a list of exact-string edits in order to one existing file ${READ_PRECONDITION}.`,
  category: "write",
  internalGate: "write",
  mutability: "write",
  resumeBehavior: "wait_permission",
  progressiveDetails:
    `Edits run in order against the accumulating text, so a later old_string may match text introduced by an earlier edit. Each edit follows the same literal rule: without replace_all it must match exactly once, and zero or multiple matches abort the whole call. ${TOOL_DETAILS}`,
  inputSchema: z.object({
    file_path: z
      .string()
      .min(1)
      .describe("Existing file path relative to the workspace, or an absolute path in a workspace directory."),
    edits: z
      .array(exactEditSchema)
      .min(1)
      .describe("Ordered literal edits: [{ old_string, new_string, replace_all? }]. Each entry is matched against the result of the previous entry."),
  }),
  getPattern(args) {
    return typeof args === "object" && args && "file_path" in args &&
      typeof (args as { file_path?: unknown }).file_path === "string"
      ? (args as { file_path: string }).file_path
      : undefined;
  },
  async execute(input) {
    const args = input.args as {
      file_path: string;
      edits: Array<{ old_string: string; new_string: string; replace_all?: boolean }>;
    };
    return applyFileEdits(
      input,
      args.file_path,
      args.edits.map((edit) => ({
        oldString: edit.old_string,
        newString: edit.new_string,
        replaceAll: edit.replace_all === true,
      })),
    );
  },
};
