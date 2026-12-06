import { useState } from "react";


const expandedRows = new Map<string, boolean>();
const MAX_REMEMBERED_ROWS = 500;

export function useActivityDisclosure(rememberKey?: string, defaultExpanded = false) {
  const read = () => rememberKey ? expandedRows.get(rememberKey) ?? defaultExpanded : defaultExpanded;
  const [selection, setSelection] = useState<{ key: string | undefined; expanded: boolean } | null>(null);
  
  const expanded = selection && selection.key === rememberKey ? selection.expanded : read();

  const set = (next: boolean) => {
    if (rememberKey) {
      expandedRows.delete(rememberKey);
      expandedRows.set(rememberKey, next);
      if (expandedRows.size > MAX_REMEMBERED_ROWS) {
        expandedRows.delete(expandedRows.keys().next().value!);
      }
    }
    setSelection({ key: rememberKey, expanded: next });
  };
  const toggle = () => set(!expanded);
  return [expanded, toggle, set] as const;
}
