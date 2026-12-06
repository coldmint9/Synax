import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { useSessionWorkspaceStore } from "../../features/agent-workspace/state/sessionWorkspaceStore";
import { useTerminalStore } from "../../features/terminal/terminalStore";


const menuApi = vi.hoisted(() => {
  const handlers = {
    navigate: null as ((path: string) => void) | null,
    action: null as ((action: string) => void) | null,
  };
  const api = {
    closeWindow: vi.fn(async () => true),
    onMenuNavigate: vi.fn((callback: (path: string) => void) => {
      handlers.navigate = callback;
      return () => {
        if (handlers.navigate === callback) handlers.navigate = null;
      };
    }),
    onMenuAction: vi.fn((callback: (action: string) => void) => {
      handlers.action = callback;
      return () => {
        if (handlers.action === callback) handlers.action = null;
      };
    }),
    updateMenuState: vi.fn(),
    updateProjects: vi.fn(),
  };
  (window as Window & { electronAPI?: typeof api }).electronAPI = api;
  return Object.assign(api, { handlers });
});

import { closeActiveTab, useElectronMenu } from "./electron-menu";

beforeEach(() => {
  menuApi.closeWindow.mockClear();
  menuApi.onMenuNavigate.mockClear();
  menuApi.onMenuAction.mockClear();
  menuApi.updateMenuState.mockClear();
  menuApi.updateProjects.mockClear();
  useSessionWorkspaceStore.setState({
    layouts: {},
    activeWorkspaceId: "default",
    sessions: {},
  });
  useTerminalStore.setState({ open: false, tabs: [], activeId: null });
});

function openFileTab() {
  const store = useSessionWorkspaceStore.getState();
  store.setActiveWorkspace("checkout");
  store.openTab("session", { kind: "file", title: "a.ts", path: "a.ts" });
}

function openTerminalTab() {
  useTerminalStore.setState({
    open: true,
    tabs: [
      {
        id: "t1",
        legacy: {
          sessionId: "session",
          projectId: "project",
          process: {} as never,
          cwd: "/tmp",
        },
      },
    ],
    activeId: "t1",
  });
}

function focusTerminalDrawer(): () => void {
  const drawer = document.createElement("section");
  drawer.className = "terminal-drawer";
  const screen = document.createElement("div");
  screen.tabIndex = -1;
  drawer.appendChild(screen);
  document.body.appendChild(drawer);
  screen.focus();
  return () => drawer.remove();
}

describe("closeActiveTab", () => {
  it("closes the active workspace tab instead of the window", () => {
    openFileTab();

    closeActiveTab();

    expect(
      useSessionWorkspaceStore.getState().layouts.checkout.tabs,
    ).toHaveLength(0);
    expect(menuApi.closeWindow).not.toHaveBeenCalled();
  });

  it("closes the terminal tab while the terminal owns focus", () => {
    openFileTab();
    openTerminalTab();
    const release = focusTerminalDrawer();

    try {
      closeActiveTab();
    } finally {
      release();
    }

    expect(useTerminalStore.getState().tabs).toHaveLength(0);
    expect(
      useSessionWorkspaceStore.getState().layouts.checkout.tabs,
    ).toHaveLength(1);
    expect(menuApi.closeWindow).not.toHaveBeenCalled();
  });

  it("leaves the window open when the pinned conversation tab is active", () => {
    openFileTab();
    useSessionWorkspaceStore.getState().showDashboard("session");

    closeActiveTab();

    expect(
      useSessionWorkspaceStore.getState().layouts.checkout.tabs,
    ).toHaveLength(1);
    expect(menuApi.closeWindow).not.toHaveBeenCalled();
  });

  it("never closes the window when no tab can be closed", () => {
    closeActiveTab();

    expect(menuApi.closeWindow).not.toHaveBeenCalled();
  });
});

function LocationProbe() {
  const location = useLocation();
  return createElement("output", { "data-testid": "location" }, location.pathname);
}

function MenuHost() {
  useElectronMenu();
  return createElement(LocationProbe);
}

function renderMenu(initialEntry: string): void {
  render(
    createElement(MemoryRouter, { initialEntries: [initialEntry] }, createElement(MenuHost)),
  );
}

describe("useElectronMenu", () => {
  it("navigates to paths requested by the native menu", () => {
    renderMenu("/settings");

    act(() => menuApi.handlers.navigate?.("/about"));

    expect(screen.getByTestId("location").textContent).toBe("/about");
  });

  it("routes the new-session action inside the project on screen", () => {
    renderMenu("/projects/p/sessions");

    act(() => menuApi.handlers.action?.("session:new"));

    expect(screen.getByTestId("location").textContent).toBe(
      "/projects/p/sessions/new",
    );
  });

  it("broadcasts actions whose owners live in the workbench", () => {
    const listener = vi.fn();
    document.addEventListener("menu:toggle-sidebar", listener);
    renderMenu("/");

    try {
      act(() => menuApi.handlers.action?.("toggle:sidebar"));
    } finally {
      document.removeEventListener("menu:toggle-sidebar", listener);
    }

    expect(listener).toHaveBeenCalledOnce();
  });
});
