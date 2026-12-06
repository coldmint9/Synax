import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as testingRender, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";
import type { WorkspaceEnvironmentView } from "../workspaceEnvironmentView";

const render: typeof testingRender = (ui, options) => testingRender(ui, {
  wrapper: ({ children }) => <MemoryRouter><ContextMenuProvider>{children}</ContextMenuProvider></MemoryRouter>,
  ...options,
});

import {
  registerWorkspaceSaveHandler,
  useSessionWorkspaceStore,
  workspaceLayoutOf,
  type WorkspaceTab,
} from "../state/sessionWorkspaceStore";

const mocks = vi.hoisted(() => ({
  reload: vi.fn(),
  environment: null as WorkspaceEnvironmentView | null,
}));

vi.mock("../SessionEnvironmentContext", () => ({
  useSessionWorkspaceEnvironment: () => ({
    environment: mocks.environment,
    loading: false,
    reload: mocks.reload,
  }),
}));

const { WorkspaceTabStrip } = await import("../WorkspaceChromeControls");

function matchWideViewport() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}


function seedLayout(tabs: WorkspaceTab[], activeTabId: string | null) {
  useSessionWorkspaceStore.setState({
    layouts: {
      [useSessionWorkspaceStore.getState().activeWorkspaceId]: {
        tabs,
        activeTabId,
        presentation: "dock",
      },
    },
    sessions: {},
  });
}

function layout() {
  return workspaceLayoutOf(useSessionWorkspaceStore.getState());
}

describe("WorkspaceTabStrip", () => {
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    matchWideViewport();
    mocks.reload.mockReset();
    mocks.environment = null;
    scrollIntoView.mockReset();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    seedLayout(
      [
        { id: "file:a.ts", kind: "file", title: "a.ts", path: "a.ts" },
        { id: "diff:b.ts", kind: "diff", title: "b.ts", path: "b.ts" },
        { id: "diff:c.ts", kind: "diff", title: "c.ts", path: "c.ts" },
        { id: "diff:d.ts", kind: "diff", title: "d.ts", path: "d.ts" },
      ],
      "diff:d.ts",
    );
  });

  afterEach(() => cleanup());

  it("renders every tab in a scrollable rail and keeps the active tab visible", () => {
    const { container } = render(<WorkspaceTabStrip sessionId="session-1" />);

    
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    expect(container.querySelector(".workspace-tab-rail")).toBeTruthy();
    expect(
      container.querySelectorAll('[data-file-type-icon$=".ts"]'),
    ).toHaveLength(4);
    expect(screen.queryByLabelText("还有 1 个标签")).toBeNull();
    expect(
      screen.getByRole("tab", { name: "d.ts" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(scrollIntoView).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "b.ts" }));
    expect(layout().activeTabId).toBe("diff:b.ts");
  });

  it("marks multi-project tabs with project colors without prefixing filenames", () => {
    mocks.environment = {
      sessionId: "session-1",
      projectId: "api",
      workspacePath: "/repos/api",
      branch: "main",
      headCommitSha: "head",
      dirty: false,
      additions: 0,
      deletions: 0,
      changedFiles: [],
      agentChangedFiles: [],
      subagents: [],
      refreshedAt: "2026-09-25T00:00:00.000Z",
      repositories: [
        {
          rootId: "api",
          name: "API",
          role: "primary",
          status: "ready",
          workspacePath: "/repos/api",
          branch: "main",
          headCommitSha: "head",
          dirty: false,
          additions: 0,
          deletions: 0,
          changedFiles: [],
          agentChangedFiles: [],
        },
        {
          rootId: "web",
          name: "Web",
          role: "reference",
          status: "ready",
          workspacePath: "/repos/web",
          branch: "main",
          headCommitSha: "head",
          dirty: false,
          additions: 0,
          deletions: 0,
          changedFiles: [],
          agentChangedFiles: [],
        },
      ],
    };
    seedLayout(
      [
        { id: "file@api:src/index.ts", kind: "file", title: "index.ts", path: "src/index.ts", rootId: "api" },
        { id: "file@web:src/index.ts", kind: "file", title: "index.ts", path: "src/index.ts", rootId: "web" },
      ],
      "file@api:src/index.ts",
    );

    const { container } = render(<WorkspaceTabStrip sessionId="session-1" />);
    const colors = [...container.querySelectorAll<HTMLElement>(".workspace-tab-item")]
      .map((item) => item.dataset.projectColor);
    expect(screen.getAllByRole("tab", { name: "index.ts" })).toHaveLength(2);
    expect(colors.every((color) => color && color !== "default")).toBe(true);
    expect(new Set(colors).size).toBe(2);
  });

  it("marks a diff tab that shares a file name with an open editor tab", () => {
    seedLayout(
      [
        { id: "file:src/app.ts", kind: "file", title: "app.ts", path: "src/app.ts" },
        { id: "diff:src/app.ts", kind: "diff", title: "app.ts", path: "src/app.ts" },
      ],
      "diff:src/app.ts",
    );

    render(<WorkspaceTabStrip sessionId="session-1" />);

    const [fileTab, diffTab] = screen.getAllByRole("tab", { name: /app\.ts/ });
    expect(within(fileTab).queryByText("diff")).toBeNull();
    expect(within(diffTab).getByText("diff")).toBeTruthy();
  });

  it("pins the conversation tab and keeps documents open while switching to it", () => {
    const { container } = render(<WorkspaceTabStrip sessionId="session-1" />);
    const conversation = screen.getByRole("tab", { name: "对话" });
    const rail = container.querySelector(".workspace-tab-rail");
    expect(rail?.firstElementChild).toBe(conversation);
    expect(conversation.getAttribute("aria-selected")).toBe("false");
    
    expect(
      within(conversation).queryByRole("button", { name: /关闭/ }),
    ).toBeNull();

    fireEvent.click(conversation);
    expect(layout().activeTabId).toBeNull();
    expect(layout().tabs).toHaveLength(4);
    expect(conversation.getAttribute("aria-selected")).toBe("true");
  });

  it("closes a tab and selects the remaining tab", () => {
    render(<WorkspaceTabStrip sessionId="session-1" />);

    fireEvent.click(screen.getByLabelText("关闭 d.ts"));

    expect(layout()).toMatchObject({
      activeTabId: "diff:c.ts",
      presentation: "dock",
    });
  });

  it("toggles fullscreen mode without a manual refresh control", () => {
    render(<WorkspaceTabStrip sessionId="session-1" />);

    expect(screen.queryByLabelText("刷新工作区")).toBeNull();
    expect(mocks.reload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("全屏"));
    expect(layout().presentation).toBe("focus");

    fireEvent.click(screen.getByLabelText("退出全屏"));
    expect(layout().presentation).toBe("dock");
  });

  it("guards dirty tabs during close-others and cancellation", () => {
    useSessionWorkspaceStore.getState().setTabDirty("session-1", "diff:c.ts", true);
    render(<WorkspaceTabStrip sessionId="session-1" />);
    fireEvent.contextMenu(screen.getByRole("tab", { name: "a.ts" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭其他标签" }));
    expect(screen.getByRole("dialog", { name: "文件有未保存的修改" })).toBeTruthy();
    expect(layout().tabs.some((tab) => tab.id === "diff:c.ts")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(layout().tabs.some((tab) => tab.id === "diff:c.ts")).toBe(true);
  });

  it("saves a dirty tab before closing the rest", async () => {
    useSessionWorkspaceStore.getState().setTabDirty("session-1", "diff:c.ts", true);
    const save = vi.fn().mockResolvedValue(true);
    const unregister = registerWorkspaceSaveHandler("session-1", "diff:c.ts", save);
    render(<WorkspaceTabStrip sessionId="session-1" />);
    fireEvent.contextMenu(screen.getByRole("tab", { name: "a.ts" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭其他标签" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并关闭" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(layout().tabs.map((tab) => tab.id)).toEqual(["file:a.ts"]));
    unregister();
  });

  it("closes every document from the bar header in one action", () => {
    render(<WorkspaceTabStrip sessionId="session-1" />);

    fireEvent.click(screen.getByLabelText("关闭全部页签"));

    expect(layout().tabs).toHaveLength(0);
    expect(layout().activeTabId).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("asks before discarding unsaved work when closing all", () => {
    useSessionWorkspaceStore.getState().setTabDirty("session-1", "diff:c.ts", true);
    render(<WorkspaceTabStrip sessionId="session-1" />);

    fireEvent.click(screen.getByLabelText("关闭全部页签"));

    expect(
      screen.getByRole("dialog", { name: "文件有未保存的修改" }),
    ).toBeTruthy();
    expect(layout().tabs.some((tab) => tab.id === "diff:c.ts")).toBe(true);
  });

  it("hides the whole bar once the last document tab closes", () => {
    seedLayout(
      [{ id: "file:a.ts", kind: "file", title: "a.ts", path: "a.ts" }],
      "file:a.ts",
    );

    render(<WorkspaceTabStrip sessionId="session-1" />);
    expect(screen.getByRole("tab", { name: "a.ts" })).toBeTruthy();

    fireEvent.click(screen.getByLabelText("关闭 a.ts"));

    expect(layout().tabs).toHaveLength(0);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByLabelText("刷新工作区")).toBeNull();
  });

  it("offers no fullscreen control while the conversation owns the surface", () => {
    render(<WorkspaceTabStrip sessionId="session-1" />);
    expect(screen.getByLabelText("全屏")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "对话" }));

    expect(screen.queryByLabelText("全屏")).toBeNull();
  });
});
