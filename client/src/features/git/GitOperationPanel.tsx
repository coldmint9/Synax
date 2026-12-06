import { useId, useMemo, useState } from "react";
import { Folder } from "@/shared/ui/icons";
import type { GitActionResult } from "../../../../services/local-node/modules/git-history-contracts";
import { Button } from "../../shared/ui/ui/Button";

type Operation = NonNullable<GitActionResult["operation"]>;


const OPERATION_LABEL: Record<Operation, string> = {
  merge: "合并",
  rebase: "变基",
  "cherry-pick": "拣选",
};

export interface ConflictEntry {
  path: string;
  
  directory: string;
  name: string;
}


export function sharedDirectory(paths: string[]): string {
  if (!paths.length) return "";
  const segments = paths.map((path) => path.split("/").slice(0, -1));
  const first = segments[0] ?? [];
  let depth = first.length;
  for (const current of segments.slice(1)) {
    let shared = 0;
    while (
      shared < depth &&
      shared < current.length &&
      current[shared] === first[shared]
    ) {
      shared += 1;
    }
    depth = shared;
    if (!depth) return "";
  }
  return first.slice(0, depth).join("/");
}


export function describeConflicts(paths: string[]): {
  directory: string;
  entries: ConflictEntry[];
} {
  const directory = sharedDirectory(paths);
  const prefix = directory ? `${directory}/` : "";
  const entries = paths.map((path) => {
    const relative = prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
    const cut = relative.lastIndexOf("/");
    return {
      path,
      directory: cut >= 0 ? relative.slice(0, cut + 1) : "",
      name: cut >= 0 ? relative.slice(cut + 1) : relative,
    };
  });
  return { directory, entries };
}





export function GitOperationPanel({
  operation,
  conflicts,
  output,
  onOpenConflict,
  onContinue,
  onAbort,
}: {
  operation: Operation;
  
  conflicts: string[];
  output?: string;
  onOpenConflict: (path: string) => void;
  onContinue: () => void;
  onAbort: () => void;
}) {
  const [showOutput, setShowOutput] = useState(false);
  const outputId = useId();
  const { directory, entries } = useMemo(
    () => describeConflicts(conflicts),
    [conflicts],
  );
  const label = OPERATION_LABEL[operation];
  const blocked = entries.length > 0;

  return (
    <section className="git-operation-panel" aria-label={`${label}未完成`}>
      <div className="git-operation-panel__head">
        <p className="git-operation-panel__state">
          <span className="git-operation-panel__signal" aria-hidden="true" />
          {label}未完成
        </p>
        {output ? (
          <button
            type="button"
            className="git-control git-operation-panel__link"
            aria-expanded={showOutput}
            aria-controls={outputId}
            onClick={() => setShowOutput((open) => !open)}
          >
            {showOutput ? "收起输出" : "查看输出"}
          </button>
        ) : null}
      </div>
      {output && showOutput ? (
        <pre className="git-operation-panel__output" id={outputId}>
          {output}
        </pre>
      ) : null}
      {entries.length > 0 ? (
        <div className="git-operation-panel__group">
          {directory ? (
            <p className="git-operation-panel__dir" title={directory}>
              <Folder size={11} aria-hidden="true" />
              <span>{directory}</span>
            </p>
          ) : null}
          <ul className="git-operation-panel__files">
            {entries.map((entry) => (
              <li className="git-operation-panel__file" key={entry.path}>
                <span className="git-operation-panel__node" aria-hidden="true" />
                <span className="git-operation-panel__path" title={entry.path}>
                  {entry.directory ? (
                    <span className="git-operation-panel__path-dir">
                      {entry.directory}
                    </span>
                  ) : null}
                  <span className="git-operation-panel__path-name">
                    {entry.name}
                  </span>
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  className="git-control shrink-0"
                  aria-label={`解决冲突 ${entry.name}`}
                  onClick={() => onOpenConflict(entry.path)}
                >
                  解决冲突
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="git-operation-panel__foot">
        <Button
          variant="ghost"
          size="sm"
          className="git-control text-[var(--ui-subtle)] hover:text-[var(--theme-danger)]"
          onClick={onAbort}
        >
          中止{label}
        </Button>
        <div className="git-operation-panel__foot-main">
          {blocked ? (
            <p className="git-operation-panel__hint" role="status">
              还有 {entries.length} 个冲突待解决
            </p>
          ) : null}
          <Button
            variant="primary"
            size="sm"
            className="git-control disabled:border-[var(--ui-line)] disabled:bg-transparent disabled:text-[var(--ui-subtle)] disabled:opacity-100 disabled:shadow-none"
            disabled={blocked}
            onClick={onContinue}
          >
            继续{label}
          </Button>
        </div>
      </div>
    </section>
  );
}
