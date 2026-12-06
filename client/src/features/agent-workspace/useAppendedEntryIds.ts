import { useRef } from "react";

const NONE: ReadonlySet<string> = new Set<string>();







interface AppendedFrame {
  entries: readonly { id: string }[];
  scope: string | undefined;
  ids: Set<string>;
  count: number;
  appended: ReadonlySet<string>;
}















export function useAppendedEntryIds(
  entries: readonly { id: string }[],
  scope: string | undefined,
): ReadonlySet<string> {
  const stored = useRef<AppendedFrame | null>(null);
  
  
  
  let frame = stored.current;
  if (!frame || frame.entries !== entries || frame.scope !== scope) {
    const previous = frame;
    let appended: ReadonlySet<string> = NONE;
    if (previous && previous.scope === scope && entries.length > previous.count) {
      const fresh = new Set<string>();
      for (let index = previous.count; index < entries.length; index += 1) {
        const id = entries[index].id;
        if (!previous.ids.has(id)) fresh.add(id);
      }
      appended = fresh;
    }
    frame = {
      entries,
      scope,
      ids: new Set(entries.map((entry) => entry.id)),
      count: entries.length,
      appended,
    };
    stored.current = frame;
  }
  return frame.appended;
}
