import { cleanup, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  TimelineVirtualWindow,
  scrollToVirtualEntry,
  scrollTranscriptToEnd,
  tailDestination,
  virtualEntryOffset,
  virtualOffsetReader,
} from "../TimelineVirtualWindow";
import {
  scrollVirtualList,
  settleVirtualList,
  stubVirtualListLayout,
} from "../../../test/virtualListLayout";
import type { ConversationTimelineEntry } from "../buildConversationTimeline";

const VIEWPORT = 600;
const ROW = 100;

const entries: ConversationTimelineEntry[] = Array.from({ length: 1000 }, (_, i) => ({
  id: `row-${i}`, kind: "user", content: `Message ${i}`, label: "", createdAt: "",
}));

function Harness({ pinned }: { pinned?: ReadonlySet<string> } = {}) {
  const root = useRef<HTMLDivElement>(null);
  return <div ref={root} data-testid="scroll">
    <TimelineVirtualWindow
      entries={entries}
      scrollRootRef={root}
     
      pinnedEntryIds={pinned}
      renderRows={rows => rows.map(entry => <div key={entry.id}>{entry.id}</div>)}
      renderRow={entry => <div key={entry.id} data-row-body={entry.id}>{entry.id}</div>}
    />
  </div>;
}

const mountedIds = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-timeline-entry]")].map(
    node => node.dataset.timelineEntry,
  );

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("bounds the mounted rows and reports navigation offsets for the whole history", async () => {
  stubVirtualListLayout({ viewport: VIEWPORT, rowHeight: ROW });
  const view = render(<Harness />);
  const root = view.getByTestId("scroll");
  Object.defineProperty(root, "scrollHeight", { value: 200_000, configurable: true });
  await settleVirtualList();

  const mounted = mountedIds(view.container);
  expect(mounted.length).toBeGreaterThan(0);
  expect(mounted.length).toBeLessThan(40);
  expect(mounted[0]).toBe("row-0");
  
  expect(virtualEntryOffset(root, "row-500")).toBe(500 * ROW);
  expect(virtualEntryOffset(root, "missing")).toBeUndefined();

  const readRoot = vi.spyOn(root, "getBoundingClientRect");
  const offset = virtualOffsetReader(root)!;
  for (let i = 0; i < entries.length; i++) expect(offset(entries[i].id)).toBe(i * ROW);
  expect(readRoot).toHaveBeenCalledTimes(1);
  readRoot.mockRestore();

  await waitFor(() => expect(scrollToVirtualEntry(root, "row-500")).toBe(true));
  
  await settleVirtualList();
  await waitFor(() => expect(root.scrollTop).toBeGreaterThan(40_000));
  scrollVirtualList(root);
  await settleVirtualList();
  expect(mountedIds(view.container)).toContain("row-500");
  expect(mountedIds(view.container)).not.toContain("row-0");
});

it("jumps to the virtualizer's measured end instead of the scrollport's scrollHeight", async () => {
  stubVirtualListLayout({ viewport: VIEWPORT, rowHeight: ROW });
  const view = render(<Harness />);
  const root = view.getByTestId("scroll");
  
  Object.defineProperty(root, "scrollHeight", { value: 999_999, configurable: true });
  const requested: number[] = [];
  let top = 0;
  Object.defineProperty(root, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => { requested.push(value); top = value; },
  });
  await settleVirtualList();

  await waitFor(() => expect(scrollTranscriptToEnd(root)).toBe(true));
  await settleVirtualList();

  
  expect(Math.max(...requested)).toBe(entries.length * ROW);
  expect(requested).not.toContain(999_999);
});

it("keeps a pinned row mounted, and the same node, after it scrolls far out of the window", async () => {
  stubVirtualListLayout({ viewport: VIEWPORT, rowHeight: ROW });
  const view = render(<Harness pinned={new Set(["row-3"])} />);
  const root = view.getByTestId("scroll");
  Object.defineProperty(root, "scrollHeight", { value: 200_000, configurable: true });
  await settleVirtualList();
  const body = view.container.querySelector('[data-row-body="row-3"]');
  expect(body).not.toBeNull();

  scrollVirtualList(root, 5000);
  await settleVirtualList();

  
  expect(mountedIds(view.container)).not.toContain("row-4");
  expect(view.container.querySelector('[data-row-body="row-3"]')).toBe(body);
});

it("renders the whole timeline when the caller has no scroll root", async () => {
  const rows: ConversationTimelineEntry[] = entries.slice(0, 5);
  const view = render(
    <TimelineVirtualWindow
      entries={rows}

      renderRows={all => all.map(entry => <div key={entry.id}>{entry.id}</div>)}
    />,
  );
  expect(view.container.textContent).toBe("row-0row-1row-2row-3row-4");
});

it("measures the waiting status with the newly appended message", async () => {
  stubVirtualListLayout({ viewport: VIEWPORT, rowHeight: ROW });
  const root = { current: null as HTMLDivElement | null };
  const list = (count: number) => (
    <div ref={root}>
      <TimelineVirtualWindow
        entries={entries.slice(0, count)}
        scrollRootRef={root}
        renderRows={rows => rows.map(row => <div key={row.id}>{row.id}</div>)}
        tail={count > 1 && <span role="status">正在思考</span>}
      />
    </div>
  );
  const view = render(list(1));
  await settleVirtualList();
  view.rerender(list(2));
  await settleVirtualList();
  expect(view.getByRole("status").closest("[data-timeline-entry]")).toHaveAttribute(
    "data-timeline-entry", "row-1",
  );
});

describe("measured tail destination", () => {
  it("lands the last painted row at the bottom", () => {
    expect(
      tailDestination({
        rowBottom: 1047,
        listBottom: 1047,
        scrollHeight: 1304,
        clientHeight: 589,
      }),
    ).toBe(715);
  });

  it("ignores the space the virtualizer reserved for an unmeasured row", () => {
    
    
    expect(
      tailDestination({
        rowBottom: 1047,
        listBottom: 2003,
        scrollHeight: 2260,
        clientHeight: 589,
      }),
    ).toBe(715);
  });

  it("clamps to the scrollport's own range", () => {
    expect(
      tailDestination({
        rowBottom: 200,
        listBottom: 200,
        scrollHeight: 300,
        clientHeight: 600,
      }),
    ).toBe(0);
    expect(
      tailDestination({
        rowBottom: 900,
        listBottom: 100,
        scrollHeight: 300,
        clientHeight: 600,
      }),
    ).toBe(300);
  });
});
