import { parsePatch } from "diff";
import { highlightLines } from "../../lib/file-code-highlight";

type DiffLineType = "file" | "hunk" | "add" | "del" | "ctx" | "meta" | "raw";

interface DiffLine {
  key: string;
  type: DiffLineType;
  oldLine: string;
  newLine: string;
  text: string;
}

export interface ParsedDiff {
  lines: DiffLine[];
  

  hunks: DiffLine[][];
}

function marker(type: DiffLineType): string {
  if (type === "add") return "+";
  if (type === "del") return "-";
  return "";
}






function cleanPath(name: string): string {
  if (!name || name === "/dev/null") return "";
  return name.replace(/^[ab]\//, "");
}

export function renderLines(raw: string): ParsedDiff {
  const lines: DiffLine[] = [];
  const hunks: DiffLine[][] = [];
  let seq = 0;
  const nextKey = () => `diff-${seq++}`;

  if (!raw.trim()) return { lines, hunks };

  try {
    const files = parsePatch(raw);
    for (const file of files) {
      const oldName = cleanPath(file.oldFileName ?? "");
      const newName = cleanPath(file.newFileName ?? "");
      
      const renamed = Boolean(oldName && newName) && oldName !== newName;
      if (renamed) {
        lines.push({
          key: nextKey(),
          type: "file",
          oldLine: "",
          newLine: "",
          text: `${oldName} → ${newName}`,
        });
      }

      for (const hunk of file.hunks) {
        const group: DiffLine[] = [];
        const push = (line: DiffLine) => {
          lines.push(line);
          group.push(line);
        };
        push({
          key: nextKey(),
          type: "hunk",
          oldLine: "",
          newLine: "",
          text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
        });

        let oldLine = hunk.oldStart;
        let newLine = hunk.newStart;
        for (const rawLine of hunk.lines) {
          const prefix = rawLine.slice(0, 1);
          const text = rawLine.slice(1);
          if (prefix === "+") {
            push({
              key: nextKey(),
              type: "add",
              oldLine: "",
              newLine: String(newLine),
              text,
            });
            newLine += 1;
          } else if (prefix === "-") {
            push({
              key: nextKey(),
              type: "del",
              oldLine: String(oldLine),
              newLine: "",
              text,
            });
            oldLine += 1;
          } else if (prefix === " ") {
            push({
              key: nextKey(),
              type: "ctx",
              oldLine: String(oldLine),
              newLine: String(newLine),
              text,
            });
            oldLine += 1;
            newLine += 1;
          } else {
            push({
              key: nextKey(),
              type: "meta",
              oldLine: "",
              newLine: "",
              text: rawLine,
            });
          }
        }

        if (group.length > 1) hunks.push(group);
      }
    }
  } catch {
    lines.push({
      key: nextKey(),
      type: "raw",
      oldLine: "",
      newLine: "",
      text: raw,
    });
  }

  
  const hasCodeRows = lines.some(
    (line) => line.type === "add" || line.type === "del" || line.type === "ctx",
  );
  if (!hasCodeRows && raw.trim()) {
    return {
      lines: [
        { key: nextKey(), type: "raw", oldLine: "", newLine: "", text: raw },
      ],
      hunks: [],
    };
  }

  return { lines, hunks };
}








export async function highlightHunks(
  hunks: DiffLine[][],
  path: string,
): Promise<Record<string, string>> {
  const html: Record<string, string> = {};
  await Promise.all(
    hunks.map(async (group) => {
      const oldRows = group.filter(
        (line) => line.type === "del" || line.type === "ctx",
      );
      const newRows = group.filter(
        (line) => line.type === "add" || line.type === "ctx",
      );
      const [oldHtml, newHtml] = await Promise.all([
        oldRows.length
          ? highlightLines(oldRows.map((line) => line.text).join("\n"), path)
          : [],
        newRows.length
          ? highlightLines(newRows.map((line) => line.text).join("\n"), path)
          : [],
      ]);
      oldRows.forEach((row, index) => {
        if (oldHtml[index] !== undefined) html[row.key] = oldHtml[index];
      });
      newRows.forEach((row, index) => {
        if (newHtml[index] !== undefined) html[row.key] = newHtml[index];
      });
    }),
  );
  return html;
}


function DiffRow({ line, html }: { line: DiffLine; html?: string }) {
  if (line.type === "file" || line.type === "hunk" || line.type === "meta") {
    return (
      <tr className={`diff-row diff-row--${line.type}`}>
        <td className={`diff-band diff-band--${line.type}`} colSpan={4}>
          {line.text}
        </td>
      </tr>
    );
  }
  if (line.type === "raw") {
    return (
      <tr className="diff-row diff-row--raw">
        <td className="diff-raw" colSpan={4}>
          {line.text}
        </td>
      </tr>
    );
  }
  return (
    <tr className={`diff-row diff-row--${line.type}`}>
      <td className="diff-num diff-num--old">{line.oldLine}</td>
      <td className="diff-num diff-num--new">{line.newLine}</td>
      <td className="diff-marker">{marker(line.type)}</td>
      <td className="diff-text">
        {html !== undefined ? (
          <span dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          line.text
        )}
      </td>
    </tr>
  );
}

export function UnifiedDiffContent({
  parsed,
  lineHtml,
}: {
  parsed: ParsedDiff;
  lineHtml: Record<string, string>;
}) {
  return (
    <table className="diff-table">
      <tbody>
        {parsed.lines.map((line) => (
          <DiffRow key={line.key} line={line} html={lineHtml[line.key]} />
        ))}
      </tbody>
    </table>
  );
}
