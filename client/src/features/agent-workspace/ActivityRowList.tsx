import { useMemo, type ReactNode } from "react";
import { useAppendedEntryIds } from "./useAppendedEntryIds";

export interface ActivityRowItem {
  key: string;
  node: ReactNode;
}

interface Props {
  
  rememberKey?: string;
  rows: readonly ActivityRowItem[];
  
  animate: boolean;
}












export function ActivityRowList({ rememberKey, rows, animate }: Props) {
  const rowIds = useMemo(() => rows.map((row) => ({ id: row.key })), [rows]);
  const appended = useAppendedEntryIds(rowIds, rememberKey);

  return (
    <div className="session-process-list">
      {rows.map((row) => (
        <div
          key={row.key}
          className="session-process-row"
          data-row-key={row.key}
          data-row-appended={(animate && appended.has(row.key)) || undefined}
        >
          {row.node}
        </div>
      ))}
    </div>
  );
}
