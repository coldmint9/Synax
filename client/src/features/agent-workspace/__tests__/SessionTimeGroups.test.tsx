import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { SessionGroup, SessionTreeNode } from "../useSessionList";
import { SessionTimeGroups, type SessionListVirtualMetrics } from "../SessionTimeGroups";
import { useShellStore } from "../../../shared/state/shellStore";


const railMetrics: SessionListVirtualMetrics = {
  rowHeight: 34,
  previewRowHeight: 49,
  headerHeight: 20,
  headerSeparation: 16,
  maxHeight: 360,
};

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh",
    t: (key: string) =>
      ({
        sessionGroupStatusWaiting: "等待你处理",
        activityStatusFailed: "失败",
        activityStatusRunning: "进行中",
        activityStatusCompleted: "已完成",
      })[key] ?? key,
  }),
}));
vi.mock("../SessionTreeItem", () => ({ SessionTreeItem: ({ node }: { node: SessionTreeNode }) => <button className="session-list-item" data-session={node.session.id}>{node.session.id}</button> }));
vi.mock("../SynaxWordmark", () => ({ SynaxWordmark: () => <span>Synax</span> }));

const group = (count: number, key = "sessions"): SessionGroup => ({
  key, label: key, count, collapsed: false,
  sessions: Array.from({ length: count }, (_, i) => ({ session: { id: `${key}-${i}` }, depth: 0, children: [], expanded: false }) as SessionTreeNode),
});
const props = (overrides: Partial<ComponentProps<typeof SessionTimeGroups>> = {}): ComponentProps<typeof SessionTimeGroups> => ({
  groups: [group(45)], selectedId: null, isLoadingMore: false, hasMore: false,
  onSelect: vi.fn(), onToggleGroup: vi.fn(), onToggleExpand: vi.fn(), onLoadMore: vi.fn(), onDelete: vi.fn(), ...overrides,
});
const rows = (container: HTMLElement) => container.querySelectorAll("[data-session]");
const expand = () => screen.getByRole("button", { name: /展开更多/ });

it("starts with 30 total rows across pinned and ordinary groups", () => {
  const { container } = render(<SessionTimeGroups {...props({ groups: [group(8, "pinned:sessions"), group(80)] })} />);
  expect(rows(container)).toHaveLength(30);
  expect(screen.queryByText("sessions-21")).not.toBeNull();
  expect(screen.queryByText("sessions-22")).toBeNull();
});

it("counts headings from the rows it renders and drops groups left empty", () => {
  const { container } = render(
    <SessionTimeGroups
      {...props({
        groups: [
          group(8, "pinned:sessions"),
          group(20, "intent:A"),
          group(40, "intent:B"),
          group(10, "intent:C"),
        ],
      })}
    />,
  );
  expect(rows(container)).toHaveLength(30);
  const headings = Array.from(
    container.querySelectorAll(".session-list-section-label"),
    (node) => node.textContent ?? "",
  );
  expect(headings).toContain("intent:B· 2");
  expect(headings.some((text) => text.startsWith("intent:C"))).toBe(false);
  expect(container.querySelectorAll('[data-session^="intent:C-"]')).toHaveLength(0);
});

it("never loads or reveals another page merely from scrolling", () => {
  const input = props({ groups: [group(80)], hasMore: true });
  const { container } = render(<SessionTimeGroups {...input} />);
  fireEvent.scroll(container.querySelector(".session-list-groups")!);
  expect(rows(container)).toHaveLength(30);
  expect(input.onLoadMore).not.toHaveBeenCalled();
});

it("never cuts a fork chip away from the rows it opens", () => {
  const roots = Array.from(
    { length: 29 },
    (_, index) =>
      ({ session: { id: `root-${index}` }, depth: 0, children: [], expanded: false }) as SessionTreeNode,
  );
  const forked = (id: string): SessionTreeNode =>
    ({ session: { id }, depth: 1, children: [], expanded: false }) as SessionTreeNode;
  const parent = {
    session: { id: "parent" },
    depth: 0,
    children: [forked("fork-1"), forked("fork-2")],
    expanded: true,
  } as SessionTreeNode;
  const nodes = [...roots, parent, ...parent.children];
  const { container } = render(
    <SessionTimeGroups
      {...props({
        groups: [{ key: "sessions", label: "", count: nodes.length, collapsed: false, sessions: nodes }],
      })}
    />,
  );

  
  
  expect(rows(container)).toHaveLength(32);
  expect(screen.queryByText("fork-2")).not.toBeNull();
});

it("reveals cached rows in batches of 20 and animates only the added rows", () => {
  const input = props({ groups: [group(105)] });
  const { container } = render(<SessionTimeGroups {...input} />);
  const first = rows(container)[0];
  expect(rows(container)).toHaveLength(30);
  expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(0);
  fireEvent.click(expand());
  expect(rows(container)).toHaveLength(50);
  expect(rows(container)[0]).toBe(first);
  expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(20);
  container.querySelectorAll('[data-revealing="true"]').forEach((node) => fireEvent.animationEnd(node));
  expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(0);
  fireEvent.click(expand());
  expect(rows(container)).toHaveLength(70);
  expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(20);
  container.querySelectorAll('[data-revealing="true"]').forEach((node) => fireEvent.animationEnd(node));
  fireEvent.click(expand());
  expect(rows(container)).toHaveLength(90);
  expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(20);
  container.querySelectorAll('[data-revealing="true"]').forEach((node) => fireEvent.animationEnd(node));
  fireEvent.click(expand());
  expect(rows(container)).toHaveLength(105);
  expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(15);
  expect(screen.queryByRole("button", { name: /展开更多/ })).toBeNull();
  expect(input.onLoadMore).not.toHaveBeenCalled();
});

it("fetches exactly once per pending click and reveals the arriving page", async () => {
  let finish!: () => void;
  const request = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const input = props({ groups: [group(20)], hasMore: true, onLoadMore: request });
  const { container, rerender } = render(<SessionTimeGroups {...input} />);
  fireEvent.click(expand());
  expect(screen.getByRole("button", { name: /正在加载/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /正在加载/ }));
  expect(request).toHaveBeenCalledTimes(1);
  rerender(<SessionTimeGroups {...input} groups={[group(40)]} />);
  await act(async () => finish());
  expect(rows(container)).toHaveLength(40);
  expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(20);
});

it("keeps the existing rows on failure and retries the same next page", async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
  const input = props({ groups: [group(20)], hasMore: true, onLoadMore: request });
  const { container, rerender } = render(<SessionTimeGroups {...input} />);
  fireEvent.click(expand());
  await screen.findByRole("alert");
  expect(rows(container)).toHaveLength(20);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  rerender(<SessionTimeGroups {...input} groups={[group(60)]} />);
  expect(rows(container)).toHaveLength(40);
});

it("offers expansion when the current page contains no matching sessions", async () => {
  const input = props({ groups: [], hasMore: true, onLoadMore: vi.fn(async () => {}) });
  render(<SessionTimeGroups {...input} />);
  fireEvent.click(expand());
  await waitFor(() => expect(input.onLoadMore).toHaveBeenCalledTimes(1));
});

it("returns to 30 visible rows when the workspace or search key changes", () => {
  const input = props({ groups: [group(105)] });
  const { container, rerender } = render(<SessionTimeGroups key="first" {...input} />);
  expect(rows(container)).toHaveLength(30);
  fireEvent.click(expand());
  expect(rows(container)).toHaveLength(50);
  rerender(<SessionTimeGroups key="new-query" {...input} />);
  expect(rows(container)).toHaveLength(30);
});

it("retries an API-store page error via load-more instead of refreshing page one", async () => {
  const request = vi.fn(async () => {});
  const refresh = vi.fn();
  const input = props({ groups: [group(20)], hasMore: true, onLoadMore: request, onRetry: refresh });
  const { rerender } = render(<SessionTimeGroups {...input} />);
  fireEvent.click(expand());
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  rerender(<SessionTimeGroups {...input} error="offline" />);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(refresh).not.toHaveBeenCalled();
});

it("renders expansion immediately without animation or clipped shadows under reduced motion", () => {
  const spy = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList);
  try {
    const { container } = render(<SessionTimeGroups {...props({ groups: [group(105)] })} />);
    fireEvent.click(expand());
    expect(rows(container)).toHaveLength(50);
    expect(container.querySelectorAll('[data-revealing="true"]')).toHaveLength(0);
  } finally { spy.mockRestore(); }
});

it("collapses a section that owns a toggle", () => {
  const input = props({
    groups: [
      { ...group(2, "intent:缺陷修复"), collapsible: true, collapsed: true },
    ],
  });
  const { container } = render(<SessionTimeGroups {...input} />);

  const toggle = container.querySelector(".session-list-section-toggle")!;
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  const content = container.querySelector(".session-list-section-content")!;
  expect(content).toHaveAttribute("data-collapsed", "true");
  expect(content).toHaveAttribute("inert");
});

it("never collapses ordinary sessions, even with a stale collapsed flag", () => {
  const input = props({ groups: [{ ...group(1, "pinned:sessions"), collapsible: true, collapsed: true }, { ...group(80), collapsed: true }] });
  const { container } = render(<SessionTimeGroups {...input} />);
  expect(container.querySelectorAll(".session-list-section-toggle")).toHaveLength(1);
  const label = container.querySelector(".session-list-section-label")!;
  expect(label.tagName).toBe("DIV");
  expect(label.querySelector("svg")).toBeNull();
  fireEvent.click(label);
  expect(input.onToggleGroup).not.toHaveBeenCalled();
  const ordinary = label.parentElement!.querySelector(".session-list-section-content")!;
  expect(ordinary).toHaveAttribute("data-collapsed", "false");
  expect(ordinary).not.toHaveAttribute("inert");
  expect(expand()).toBeEnabled();
  expect(container.querySelector(".lucide-pin")).toBeNull();
});

it("draws the run-state mix of a group most urgent first", () => {
  const input = props({
    groups: [
      {
        ...group(4, "intent:缺陷修复"),
        collapsible: true,
        statusCounts: { warning: 2, danger: 1, running: 3, success: 1 },
      },
    ],
  });
  const { container } = render(<SessionTimeGroups {...input} />);

  const dots = Array.from(
    container.querySelectorAll(".session-list-group-status-dot"),
  );
  expect(dots.map((dot) => dot.className)).toEqual([
    expect.stringContaining("bg-warning"),
    expect.stringContaining("bg-destructive"),
    expect.stringContaining("bg-run"),
    expect.stringContaining("bg-success"),
  ]);
  expect(container.querySelector(".session-list-group-status")).toHaveAttribute(
    "aria-label",
    "等待你处理 2 · 失败 1 · 进行中 3 · 已完成 1",
  );
});

it("mounts one window of rows and keeps the full list in its spacer", () => {
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, sessionListDisplayMode: "title" },
  }));
  const input = props({ groups: [group(105)], virtualize: railMetrics });
  const { container } = render(<SessionTimeGroups {...input} />);

  
  const windowed = container.querySelector(".session-list-window")!;
  expect(windowed).toHaveAttribute("data-total-count", "31");
  const mounted = rows(container);
  expect(mounted.length).toBeGreaterThan(0);
  expect(mounted.length).toBeLessThan(31);
  
  
  expect(
    (container.querySelector(".session-list-window-space") as HTMLElement).style.height,
  ).toBe(`${20 + 30 * 34 + 34}px`);
  
  expect(screen.queryByRole("button", { name: /展开更多/ })).toBeNull();
});

it("keeps the reveal entry as the window's last row and grows the page on expansion", () => {
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, sessionListDisplayMode: "title" },
  }));
  
  
  const input = props({
    groups: [group(105)],
    virtualize: { ...railMetrics, maxHeight: 4000 },
  });
  const { container } = render(<SessionTimeGroups {...input} />);

  const windowed = container.querySelector(".session-list-window")!;
  const entry = expand();
  expect(windowed.contains(entry)).toBe(true);
  expect(entry.closest(".session-list-window-row")).not.toBeNull();
  const lastRow = container.querySelector('[data-session="sessions-29"]')!;
  expect(
    lastRow.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  fireEvent.click(entry);

  expect(container.querySelector(".session-list-window")).toHaveAttribute(
    "data-total-count",
    "51",
  );
  expect(input.onLoadMore).not.toHaveBeenCalled();
});

it("still reports every row of the page, not only the mounted window", () => {
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, sessionListDisplayMode: "title" },
  }));
  const onRenderedRows = vi.fn();
  render(
    <SessionTimeGroups
      {...props({ groups: [group(105)], virtualize: railMetrics, onRenderedRows })}
    />,
  );

  
  const reported = onRenderedRows.mock.calls.at(-1)?.[0] ?? [];
  expect(reported).toHaveLength(30);
});

it("drops a collapsed group's rows from the virtual window", () => {
  const input = props({
    groups: [{ ...group(4, "intent:缺陷修复"), collapsible: true, collapsed: true }],
    virtualize: railMetrics,
  });
  const { container } = render(<SessionTimeGroups {...input} />);

  
  expect(container.querySelector(".session-list-window")).toHaveAttribute(
    "data-total-count",
    "1",
  );
  expect(rows(container)).toHaveLength(0);
  expect(screen.getByRole("button", { name: /intent:缺陷修复/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

it("omits the dot row for a group without run-state counts", () => {
  const { container } = render(
    <SessionTimeGroups {...props({ groups: [group(3)] })} />,
  );

  expect(container.querySelector(".session-list-group-status")).toBeNull();
});
