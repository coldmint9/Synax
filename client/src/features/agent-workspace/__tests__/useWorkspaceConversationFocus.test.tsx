import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useWorkspaceConversationFocus } from "../useWorkspaceConversationFocus";
import {
  useSessionWorkspaceStore,
  type WorkspaceTab,
} from "../state/sessionWorkspaceStore";

const TABS: WorkspaceTab[] = [
  { id: "file:a.ts", kind: "file", title: "a.ts", path: "a.ts" },
  { id: "diff:b.ts", kind: "diff", title: "b.ts", path: "b.ts" },
];

function seed(activeTabId: string | null) {
  const workspaceId = useSessionWorkspaceStore.getState().activeWorkspaceId;
  useSessionWorkspaceStore.setState({
    layouts: {
      [workspaceId]: { tabs: TABS, activeTabId, presentation: "focus" },
    },
    sessions: {},
  });
}

function layout() {
  const state = useSessionWorkspaceStore.getState();
  return state.layouts[state.activeWorkspaceId];
}

describe("useWorkspaceConversationFocus", () => {
  afterEach(() => cleanup());

  it("returns the surface to the conversation when the session changes", () => {
    seed("diff:b.ts");
    const { rerender } = renderHook(
      ({ sessionId }) => useWorkspaceConversationFocus(sessionId),
      { initialProps: { sessionId: "session-a" } },
    );
    expect(layout().activeTabId).toBe("diff:b.ts");

    rerender({ sessionId: "session-b" });

    expect(layout().activeTabId).toBeNull();
    
    expect(layout().tabs.map((tab) => tab.id)).toEqual(["file:a.ts", "diff:b.ts"]);
  });

  it("keeps a file opened on arrival in front of the conversation", () => {
    seed("file:a.ts");

    renderHook(() => useWorkspaceConversationFocus("session-a"));

    expect(layout().activeTabId).toBe("file:a.ts");
  });

  it("ignores re-renders and transient nulls for the same conversation", () => {
    seed("file:a.ts");
    const { rerender } = renderHook(
      ({ sessionId }: { sessionId: string | null }) =>
        useWorkspaceConversationFocus(sessionId),
      { initialProps: { sessionId: "session-a" } },
    );

    rerender({ sessionId: "session-a" });
    rerender({ sessionId: null });
    rerender({ sessionId: "session-a" });

    expect(layout().activeTabId).toBe("file:a.ts");
  });
});
