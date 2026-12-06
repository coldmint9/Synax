import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  EMPTY_SESSION_WORKSPACE,
  openWorkspaceDiff,
  openWorkspaceFile,
  openWorkspaceSubagent,
  openWorkspaceTab,
  useSessionWorkspace,
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "../sessionWorkspaceStore";

function layout() {
  return workspaceLayoutOf(useSessionWorkspaceStore.getState());
}

describe("sessionWorkspaceStore", () => {
  beforeEach(() => {
    useSessionWorkspaceStore.getState().setActiveWorkspace("default");
    useSessionWorkspaceStore.getState().closeAll("test");
    useSessionWorkspaceStore.setState({ sessions: {}, layouts: {} });
  });

  it("opens child conversations beside the parent without discarding file tabs", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openTab("parent", { kind: "file", title: "a.ts", path: "a.ts", dirty: true });
    store.enterFocus("parent");
    openWorkspaceSubagent("parent", "child-a", "林墨");
    expect(layout()).toMatchObject({
      tabs: [{ id: "file:a.ts", dirty: true }],
      activeTabId: "file:a.ts",
      presentation: "focus",
    });
    expect(useSessionWorkspaceStore.getState().sessions.parent).toMatchObject({
      subagent: { sessionId: "child-a", title: "林墨" },
    });
    openWorkspaceSubagent("parent", "child-b", "江岚");
    expect(useSessionWorkspaceStore.getState().sessions.parent.subagent?.sessionId).toBe("child-b");
    expect(useSessionWorkspaceStore.getState().sessions.other).toBeUndefined();
    store.closeSubagent("parent");
    expect(useSessionWorkspaceStore.getState().sessions.parent.subagent).toBeUndefined();
    expect(layout().tabs).toHaveLength(1);
  });

  it("keeps the file viewer readable while a child conversation is open", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openTab("parent", {
      kind: "file",
      title: "nav.html",
      path: "nav.html",
    });
    openWorkspaceSubagent("parent", "child-a", "林墨");

    
    const view = renderHook(() => useSessionWorkspace("parent"));
    expect(view.result.current.activeTabId).toBe("file:nav.html");
    expect(view.result.current.presentation).toBe("dock");
    expect(view.result.current.subagent).toMatchObject({ sessionId: "child-a" });

    
    act(() => store.closeSubagent("parent"));
    expect(view.result.current.activeTabId).toBe("file:nav.html");
    expect(view.result.current.subagent).toBeUndefined();
    view.unmount();
  });

  it("closes a deleted child conversation without changing other parents", () => {
    openWorkspaceSubagent("parent", "child-a", "林墨");
    openWorkspaceSubagent("other", "child-b", "江岚");
    useSessionWorkspaceStore.getState().removeSessions(["child-a"]);
    expect(useSessionWorkspaceStore.getState().sessions.parent.subagent).toBeUndefined();
    expect(useSessionWorkspaceStore.getState().sessions.other.subagent?.sessionId).toBe("child-b");
  });

  it("keeps the side chat layout per conversation and restores the collapsed pill", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openSubagent("parent", "child-a", "林墨");
    store.openSideChat("parent");
    expect(
      useSessionWorkspaceStore.getState().sessions.parent,
    ).toMatchObject({
      subagent: undefined,
      sideChat: { sessionId: null, open: true },
    });

    store.attachSideChat("parent", "side-a");
    store.collapseSideChat("parent");
    expect(
      useSessionWorkspaceStore.getState().sessions.parent.sideChat,
    ).toEqual({ sessionId: "side-a", open: false });
    expect(useSessionWorkspaceStore.getState().sessions.other).toBeUndefined();

    store.openSideChat("parent");
    expect(
      useSessionWorkspaceStore.getState().sessions.parent.sideChat,
    ).toEqual({ sessionId: "side-a", open: true });
  });

  it("adopts a stored side chat only when the conversation has none", () => {
    const store = useSessionWorkspaceStore.getState();
    store.discoverSideChat("parent", "side-a");
    expect(
      useSessionWorkspaceStore.getState().sessions.parent.sideChat,
    ).toEqual({ sessionId: "side-a", open: false });

    store.openSideChat("parent");
    store.discoverSideChat("parent", "side-b");
    expect(
      useSessionWorkspaceStore.getState().sessions.parent.sideChat,
    ).toEqual({ sessionId: "side-a", open: true });

    store.forgetSideChat("parent");
    expect(
      useSessionWorkspaceStore.getState().sessions.parent.sideChat,
    ).toBeUndefined();
  });

  it("shares one tab set across conversations and keeps the last active tab", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openTab("session-a", { kind: "diff", title: "a.ts", path: "a.ts" });
    store.openTab("session-b", { kind: "file", title: "b.ts", path: "b.ts" });
    store.activateTab("session-a", "diff:a.ts");
    store.enterFocus("session-b");

    
    expect(layout().tabs.map((tab) => tab.id)).toEqual(["diff:a.ts", "file:b.ts"]);
    expect(layout()).toMatchObject({ activeTabId: "diff:a.ts", presentation: "focus" });
  });

  it("opens tabs without leaving dock presentation", () => {
    openWorkspaceTab("session-a", {
      kind: "diff",
      title: "a.ts",
      path: "a.ts",
    });
    expect(layout().presentation).toBe("dock");
  });

  it("keeps file and diff titles concise while isolating same paths by root", () => {
    openWorkspaceFile("session-a", "src/index.ts", null, "api", "API");
    openWorkspaceDiff("session-a", "src/index.ts", "web", "Web");

    expect(layout().tabs).toEqual([
      expect.objectContaining({
        id: "file@api:src/index.ts",
        title: "index.ts",
        rootId: "api",
      }),
      expect.objectContaining({
        id: "diff@web:src/index.ts",
        title: "index.ts",
        rootId: "web",
      }),
    ]);
  });

  it("leaves fullscreen when the last tab closes", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openTab("session-a", { kind: "file", title: "a.ts", path: "a.ts" });
    store.enterFocus("session-a");
    store.closeAll("session-a");

    expect(layout()).toMatchObject({
      tabs: [],
      activeTabId: null,
      presentation: "dock",
    });
  });

  it("updates renamed file and diff tabs only within their owning repository", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openTab("session-a", { kind: "file", title: "a.ts", path: "a.ts", rootId: "api" });
    store.openTab("session-a", { kind: "diff", title: "a.ts", path: "a.ts", rootId: "api" });
    store.openTab("session-a", { kind: "file", title: "a.ts", path: "a.ts", rootId: "web" });
    store.activateTab("session-a", "file@api:a.ts");
    store.renameFileTabs("session-a", "api", "a.ts", "new.ts");
    const workspace = layout();
    expect(workspace.tabs.map((tab) => [tab.id, tab.path])).toEqual([
      ["file@api:new.ts", "new.ts"], ["diff@api:new.ts", "new.ts"], ["file@web:a.ts", "a.ts"],
    ]);
    expect(workspace.activeTabId).toBe("file@api:new.ts");
    store.closeFileTabs("session-a", "api", "new.ts");
    expect(layout().tabs).toMatchObject([{ rootId: "web", path: "a.ts" }]);
  });

  it("removes only the deleted sessions", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openSubagent("keep", "child-keep", "Keep");
    store.openSubagent("delete", "child-delete", "Delete");
    store.removeSessions(["delete"]);

    expect(useSessionWorkspaceStore.getState().sessions.keep).toBeDefined();
    expect(useSessionWorkspaceStore.getState().sessions.delete).toBeUndefined();
    expect(EMPTY_SESSION_WORKSPACE.tabs).toEqual([]);
  });

  it("closes destroyed subagent tabs in the shared layout without closing unrelated tabs", () => {
    const store = useSessionWorkspaceStore.getState();
    store.openTab("parent", {
      kind: "file",
      path: "keep.ts",
      title: "keep.ts",
    });
    store.openTab("parent", {
      kind: "subagent",
      sessionId: "child",
      title: "Child",
    });
    store.removeSessions(["child"]);
    expect(layout()).toMatchObject({
      tabs: [{ kind: "file", path: "keep.ts" }],
      activeTabId: null,
      presentation: "dock",
    });
  });
});

  it("keeps one layout per bound workspace", () => {
    const store = useSessionWorkspaceStore.getState();
    store.setActiveWorkspace("project-a");
    store.openTab("s", { kind: "file", title: "a.ts", path: "a.ts" });
    store.setActiveWorkspace("project-b");
    expect(layout().tabs).toEqual([]);
    store.setActiveWorkspace("project-a");
    expect(layout().tabs.map((tab) => tab.id)).toEqual(["file:a.ts"]);
  });
