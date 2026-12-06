import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { Virtualizer, type VirtualizerHandle } from "virtua";
import { createFrameCoalescer } from "../../shared/core/dom";
import type { ConversationTimelineEntry } from "./buildConversationTimeline";
import {
  flushTranscriptMotion,
  isTailPinned,
  registerMeasuredTail,
  releaseMeasuredTail,
  requestTailFollow,
} from "./transcriptMotion";


const BUFFER = 900;

const GAP = 20;





const PIN_LIMIT = 6;

const JUMP_HEADROOM = 0.35;




const END_SETTLE_FRAMES = 12;

const END_SETTLE_SLOP = 48;

type Navigation = {
  readOffsets: () => (id: string) => number | undefined;
  jump: (id: string) => boolean;
  anchor: (id: string, top: number) => boolean;
  
  pinToEnd: () => boolean;
  
  tail: () => number | null | undefined;
};

const navigation = new WeakMap<HTMLElement, Navigation>();










export function tailDestination(geometry: {
  
  rowBottom: number;
  
  listBottom: number;
  scrollHeight: number;
  clientHeight: number;
}): number {
  const below = Math.max(0, geometry.scrollHeight - geometry.listBottom);
  return Math.max(
    0,
    Math.min(
      geometry.rowBottom + below - geometry.clientHeight,
      geometry.scrollHeight,
    ),
  );
}


export function virtualEntryOffset(root: HTMLElement, id: string): number | undefined {
  return virtualOffsetReader(root)?.(id);
}

export function virtualOffsetReader(root: HTMLElement) {
  return navigation.get(root)?.readOffsets();
}
export function scrollToVirtualEntry(root: HTMLElement, id: string): boolean {
  return navigation.get(root)?.jump(id) ?? false;
}
export function anchorVirtualEntry(root: HTMLElement, id: string, top: number): boolean {
  return navigation.get(root)?.anchor(id, top) ?? false;
}






export function scrollTranscriptToEnd(
  root: HTMLElement | null | undefined,
): boolean {
  return root ? (navigation.get(root)?.pinToEnd() ?? false) : false;
}
















export function TimelineVirtualWindow({
  entries,
  scrollRootRef,
  renderRows,
  renderRow,
  tail,
  pinnedEntryIds,
}: {
  entries: ConversationTimelineEntry[];
  scrollRootRef?: RefObject<HTMLElement | null>;
  renderRows: (entries: ConversationTimelineEntry[], start: number) => ReactNode[];
  
  tail?: ReactNode;
  
  renderRow?: (entry: ConversationTimelineEntry, index: number) => ReactNode;
  
  pinnedEntryIds?: ReadonlySet<string>;
}) {
  const handle = useRef<VirtualizerHandle>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const indices = useMemo(() => {
    const map = new Map<string, number>();
    entries.forEach((entry, index) => map.set(entry.id, index));
    return map;
  }, [entries]);
  
  
  const indicesValue = useRef(indices);
  indicesValue.current = indices;
  const entriesValue = useRef(entries);
  entriesValue.current = entries;
  const pinnedEntryIdsValue = useRef(pinnedEntryIds);
  pinnedEntryIdsValue.current = pinnedEntryIds;

  const [pinned, setPinned] = useState<readonly string[]>([]);

  
  const listOffset = useCallback((root: HTMLElement) => {
    const node = host.current;
    return node
      ? node.getBoundingClientRect().top -
          root.getBoundingClientRect().top +
          root.scrollTop
      : 0;
  }, []);

  const settleFrame = useRef(0);
  









  const measuredTail = useCallback(
    (root: HTMLElement): number | null | undefined => {
      const api = handle.current;
      const list = host.current;
      const listEntries = entriesValue.current;
      if (!api || !list || listEntries.length === 0) return undefined;
      const [sizes] = api.cache;
      for (const node of list.querySelectorAll<HTMLElement>(
        "[data-timeline-index]",
      )) {
        const index = Number(node.getAttribute("data-timeline-index"));
        if (Number.isFinite(index) && (sizes[index] ?? -1) < 0) return null;
      }
      const row = list.querySelector<HTMLElement>(
        `[data-timeline-index="${listEntries.length - 1}"]`,
      );
      if (!row) return undefined;
      const rowRect = row.getBoundingClientRect();
      
      
      if (rowRect.height <= 0) return undefined;
      
      const spacer = root.querySelector<HTMLElement>(
        "[data-transcript-tail-hold]",
      );
      
      const toContent = root.scrollTop - root.getBoundingClientRect().top;
      return tailDestination({
        rowBottom: rowRect.bottom + toContent,
        listBottom: list.getBoundingClientRect().bottom + toContent,
        scrollHeight: root.scrollHeight - (spacer?.offsetHeight ?? 0),
        clientHeight: root.clientHeight,
      });
    },
    [],
  );

  








  const settleAtEnd = useCallback((root: HTMLElement) => {
    if (settleFrame.current) cancelAnimationFrame(settleFrame.current);
    let frames = 0;
    let stable = 0;
    let lastSize = -1;
    const step = () => {
      settleFrame.current = 0;
      const api = handle.current;
      if (!api) return;
      const measured = measuredTail(root);
      if (measured === null) {
        
        frames += 1;
        if (frames < END_SETTLE_FRAMES)
          settleFrame.current = requestAnimationFrame(step);
        return;
      }
      const target = measured ?? api.scrollSize;
      const away =
        measured === undefined
          ? target - root.scrollTop - root.clientHeight
          : target - root.scrollTop;
      if (away > END_SETTLE_SLOP && frames > 2) return;
      if (target === lastSize) stable += 1;
      else stable = 0;
      lastSize = target;
      if (away > 0) {
        if (measured === undefined) api.scrollTo(target);
        else root.scrollTop = target;
      }
      frames += 1;
      if (stable < 2 && frames < END_SETTLE_FRAMES)
        settleFrame.current = requestAnimationFrame(step);
    };
    step();
  }, [measuredTail]);

  const createNavigation = useCallback(
    (root: HTMLElement): Navigation => ({
      readOffsets: () => {
        const origin = listOffset(root);
        const api = handle.current;
        return id => {
          const index = indicesValue.current.get(id);
          return index === undefined || !api ? undefined : origin + api.getItemOffset(index);
        };
      },
      pinToEnd: () => {
        const api = handle.current;
        if (!api) return false;
        flushTranscriptMotion(root);
        
        
        const measured = measuredTail(root);
        if (measured !== null) api.scrollTo(measured ?? api.scrollSize);
        settleAtEnd(root);
        return true;
      },
      tail: () => measuredTail(root),
      jump: id => {
        const index = indicesValue.current.get(id);
        const api = handle.current;
        if (index === undefined || !api) return false;
        
        flushTranscriptMotion(root);
        root.dispatchEvent(new Event("transcript-history-reading"));
        api.scrollToIndex(index, {
          align: "start",
          offset: -root.clientHeight * JUMP_HEADROOM,
        });
        return true;
      },
      anchor: (id, top) => {
        const index = indicesValue.current.get(id);
        const api = handle.current;
        if (index === undefined || !api) return false;
        flushTranscriptMotion(root);
        api.scrollTo(api.getItemOffset(index) - top);
        return true;
      },
    }),
    [listOffset, settleAtEnd],
  );

  const registered = useRef<{ root: HTMLElement; api: Navigation } | null>(null);

  const registerNavigation = useCallback(
    (root: HTMLElement | null) => {
      const current = registered.current;
      if (current?.root === root) return;
      if (current) {
        if (navigation.get(current.root) === current.api)
          navigation.delete(current.root);
        releaseMeasuredTail(current.root);
        registered.current = null;
      }
      if (!root) return;
      const api = createNavigation(root);
      navigation.set(root, api);
      
      
      registerMeasuredTail(root, api.tail);
      registered.current = { root, api };
    },
    [createNavigation],
  );

  const syncScrollRoot = useCallback(() => {
    registerNavigation(scrollRootRef?.current ?? null);
  }, [registerNavigation, scrollRootRef]);

  



  const promotePinned = useCallback(() => {
    const pinnedIds = pinnedEntryIdsValue.current;
    if (!pinnedIds?.size) return;
    const api = handle.current;
    if (!api) return;
    const first = api.findItemIndex(api.scrollOffset);
    const last = api.findItemIndex(api.scrollOffset + api.viewportSize);
    const visited: string[] = [];
    const currentEntries = entriesValue.current;
    for (let index = first; index <= last; index += 1) {
      const entry = currentEntries[index];
      if (entry && pinnedIds.has(entry.id)) visited.push(entry.id);
    }
    setPinned(previous => {
      const known = previous.filter(id => indicesValue.current.has(id));
      const merged = known.filter(id => !visited.includes(id)).concat(visited);
      const next =
        merged.length > PIN_LIMIT ? merged.slice(merged.length - PIN_LIMIT) : merged;
      if (
        next.length === previous.length &&
        next.every((id, index) => id === previous[index])
      )
        return previous;
      return next;
    });
  }, []);

  
  
  
  const attachHost = useCallback(
    (node: HTMLDivElement | null) => {
      host.current = node;
      if (!node) return undefined;
      syncScrollRoot();
      
      
      
      const frame = createFrameCoalescer(() => {
        syncScrollRoot();
        promotePinned();
      });
      frame.schedule();
      return () => {
        frame.cancel();
        if (host.current === node) host.current = null;
        const current = registered.current;
        if (current) {
          if (navigation.get(current.root) === current.api)
            navigation.delete(current.root);
          releaseMeasuredTail(current.root);
          registered.current = null;
        }
        if (settleFrame.current) {
          cancelAnimationFrame(settleFrame.current);
          settleFrame.current = 0;
        }
      };
    },
    [pinnedEntryIds, promotePinned, syncScrollRoot],
  );

  const onWindowEvent = useCallback(() => {
    syncScrollRoot();
    promotePinned();
  }, [promotePinned, syncScrollRoot]);

  




  const onMeasured = useCallback(() => {
    onWindowEvent();
    const root = scrollRootRef?.current;
    if (!root || !isTailPinned(root)) return;
    
    if (typeof measuredTail(root) !== "number") return;
    requestTailFollow(root);
  }, [measuredTail, onWindowEvent, scrollRootRef]);

  
  
  const lastIndex = entries.length - 1;
  const waitingPrompt = tail && entries[lastIndex]?.kind === "user" ? lastIndex : -1;
  const keepMounted = useMemo(() => {
    const mounted = pinned
      .map(id => indices.get(id))
      .filter((index): index is number => index !== undefined)
      .sort((left, right) => left - right);
    if (waitingPrompt >= 0) mounted.push(waitingPrompt);
    return mounted;
  }, [pinned, indices, waitingPrompt]);

  const renderItem = useCallback(
    (entry: ConversationTimelineEntry, index: number): ReactElement => (
      <div
        key={entry.id}
        data-timeline-entry={entry.id}
        data-timeline-index={index}
        className="flex flex-col gap-5"
        style={{ paddingBottom: GAP }}
      >
        {renderRow
          ? renderRow(entry, index)
          : renderRows([entry], index)[0]}
        {index === entries.length - 1 && tail}
      </div>
    ),
    [entries.length, renderRow, renderRows, tail],
  );

  if (entries.length === 0) return <>{tail}</>;
  if (!scrollRootRef)
    return <div className="flex flex-col gap-5">{renderRows(entries, 0)}{tail}</div>;

  return (
    <div ref={attachHost}>
      <Virtualizer
        ref={handle}
        scrollRef={scrollRootRef}
        data={entries}
        bufferSize={BUFFER}
        keepMounted={keepMounted}
        onScroll={onWindowEvent}
        onResize={onMeasured}
      >
        {renderItem}
      </Virtualizer>
    </div>
  );
}
