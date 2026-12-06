








import fs from "node:fs";
import {
  binaryDiagnostic,
  FileEditError,
  noOpDiagnostic,
  notFoundDiagnostic,
  notUniqueDiagnostic,
  oldStringEmptyDiagnostic,
} from "../tools/edit-diagnostics.js";
import type { ExactEdit } from "../tools/edit-types.js";

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function decodeText(path: string, original: Buffer): { text: string; bom: boolean } {
  const bom = original.subarray(0, 3).equals(BOM);
  const body = bom ? original.subarray(3) : original;
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(body),
      bom,
    };
  } catch {
    throw new FileEditError(binaryDiagnostic(path));
  }
}

function lineOf(text: string, offset: number): number {
  let line = 0;
  for (let at = text.indexOf("\n"); at >= 0 && at < offset; at = text.indexOf("\n", at + 1))
    line += 1;
  return line + 1;
}

function candidateLines(text: string, needle: string, limit: number): number[] {
  const lines: number[] = [];
  for (let at = text.indexOf(needle); at >= 0 && lines.length < limit; at = text.indexOf(needle, at + 1))
    lines.push(lineOf(text, at));
  return lines;
}

function applyOne(
  path: string,
  text: string,
  edit: ExactEdit,
  editIndex: number,
): { text: string; replacements: number } {
  const oldString = edit.oldString.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const newString = edit.newString.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!oldString) throw new FileEditError(oldStringEmptyDiagnostic(path, editIndex));
  if (oldString === newString) throw new FileEditError(noOpDiagnostic(path, editIndex));

  if (edit.replaceAll) {
    const count = text.split(oldString).length - 1;
    if (count === 0)
      throw new FileEditError(notFoundDiagnostic({
        path, editIndex, oldString, newString, source: text,
      }));
    return { text: text.split(oldString).join(newString), replacements: count };
  }

  const first = text.indexOf(oldString);
  if (first < 0)
    throw new FileEditError(notFoundDiagnostic({
      path, editIndex, oldString, newString, source: text,
    }));
  const second = text.indexOf(oldString, first + 1);
  if (second >= 0) {
    const occurrences = text.split(oldString).length - 1;
    throw new FileEditError(notUniqueDiagnostic({
      path,
      editIndex,
      occurrences,
      candidateLines: candidateLines(text, oldString, 8),
      source: text,
    }));
  }
  return {
    text: `${text.slice(0, first)}${newString}${text.slice(first + oldString.length)}`,
    replacements: 1,
  };
}





export function applyEditsInTypeScript(
  path: string,
  original: Buffer,
  edits: readonly ExactEdit[],
): { contents: Buffer; replacements: number } {
  const { text, bom } = decodeText(path, original);
  const crlf = (text.match(/\r\n/g) ?? []).length > (text.match(/\n/g) ?? []).length / 2;
  let current = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let replacements = 0;
  for (const [index, edit] of edits.entries()) {
    const applied = applyOne(path, current, edit, index);
    current = applied.text;
    replacements += applied.replacements;
  }
  const output = crlf ? current.replace(/\n/g, "\r\n") : current;
  const contents = bom ? Buffer.concat([BOM, Buffer.from(output, "utf8")]) : Buffer.from(output, "utf8");
  return { contents, replacements };
}






export function writeBufferAtomic(target: string, contents: Buffer, mode: number): void {
  const temp = `${target}.${process.pid}.${process.hrtime.bigint()}.tmp`;
  fs.writeFileSync(temp, contents, { flag: "wx" });
  try {
    fs.chmodSync(temp, mode & 0o7777);
    fs.renameSync(temp, target);
  } catch (renameError) {
    fs.rmSync(temp, { force: true });
    try {
      fs.writeFileSync(target, contents);
      fs.chmodSync(target, mode & 0o7777);
    } catch {
      throw renameError;
    }
  }
}
