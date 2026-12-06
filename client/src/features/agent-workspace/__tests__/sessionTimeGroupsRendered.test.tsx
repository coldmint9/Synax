import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";
import { SessionTimeGroups } from "../SessionTimeGroups";
import type { SessionTreeNode, TimeGroup } from "../useSessionList";


vi.mock("../SessionTreeItem", () => ({
  SessionTreeItem: ({ node }: { node: SessionTreeNode }) => (
    <div data-testid="row">{node.session.id}</div>
  ),
}));

const session = (id: string, status: AgentSession["status"] = "completed"): AgentSession =>
  ({
    id,
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    status,
    prompt: id,
    createdAt: "2026-11-17T00:00:00Z",
    updatedAt: "2026-11-17T00:00:00Z",
    sessionMetadata: null,
  }) as AgentSession;

const node = (id: string): SessionTreeNode => ({
  session: session(id),
  depth: 0,
  children: [],
  expanded: false,
});

const group = (nodes: SessionTreeNode[], overrides: Partial<TimeGroup> = {}): TimeGroup => ({
  key: "g",
  label: "Sessions",
  sessions: nodes,
  collapsed: false,
  count: nodes.length,
  ...overrides,
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    <ContextMenuProvider>{children}</ContextMenuProvider>
  </MemoryRouter>
);

function renderList(groups: TimeGroup[], onRenderedRows: (nodes: SessionTreeNode[]) => void) {
  return render(
    <SessionTimeGroups
      groups={groups}
      selectedId={null}
      isLoadingMore={false}
      hasMore={false}
      onSelect={() => undefined}
      onToggleGroup={() => undefined}
      onToggleExpand={() => undefined}
      onLoadMore={() => undefined}
      onDelete={() => undefined}
      onRenderedRows={onRenderedRows}
    />,
    { wrapper },
  );
}

describe("rendered rows", () => {
  it("reports the revealed page, not the whole list", () => {
    const rows = Array.from({ length: 40 }, (_, index) => node(`s${index}`));
    const reported: string[][] = [];
    renderList([group(rows)], (nodes) => {
      reported.push(nodes.map((item) => item.session.id));
    });

    
    expect(reported.at(-1)).toHaveLength(30);
    expect(reported.at(-1)?.[29]).toBe("s29");
  });

  it("reports nothing for a collapsed category", () => {
    const rows = [node("a"), node("b")];
    const reported: string[][] = [];
    renderList([group(rows, { collapsible: true, collapsed: true })], (nodes) => {
      reported.push(nodes.map((item) => item.session.id));
    });

    expect(reported.at(-1)).toEqual([]);
  });
});
