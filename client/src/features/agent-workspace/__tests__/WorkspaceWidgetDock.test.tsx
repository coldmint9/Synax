import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionSidePanel } from "../SessionSidePanel";
import { WorkspaceWidgetDock } from "../WorkspaceWidgetDock";
import { WorkQuickActions } from "../WorkQuickActions";
import {
  SessionToolbarActionsTarget,
  SessionToolbarProvider,
} from "../SessionToolbarPortal";

vi.mock("../SessionWorkspacePanel", () => ({
  SessionWorkspacePanel: () => <div>Live widgets</div>,
}));
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en" }),
}));
afterEach(cleanup);

it("restores mounted card content from the header without keeping a bottom collapse button", () => {
  function Harness() {
    const [collapsed, setCollapsed] = useState(false);
    return (
      <SessionToolbarProvider>
        <header aria-label="Workspace toolbar">
          <SessionToolbarActionsTarget />
        </header>
        <WorkQuickActions
          expanded={!collapsed}
          onToggle={() => setCollapsed(!collapsed)}
          controlsId="widgets"
        />
        <SessionSidePanel
          id="widgets"
          activeViewId={collapsed ? null : "widgets"}
          views={[
            {
              id: "widgets",
              label: "Work widgets",
              width: 360,
              onResize: () => {},
              onResizeKeyDown: () => {},
              content: <WorkspaceWidgetDock sessionId="session" />,
            },
          ]}
          minWidth={240}
          maxWidth={960}
        />
      </SessionToolbarProvider>
    );
  }
  const view = render(<Harness />);
  const content = screen.getByText("Live widgets");
  expect(view.container.querySelector("aside")).toHaveStyle({ width: "360px" });
  fireEvent.click(
    screen.getByRole("button", { name: "Collapse work widgets" }),
  );
  expect(view.container.querySelector("aside")).not.toBeVisible();
  expect(content).not.toBeVisible();
  expect(view.container.querySelector('[role="separator"]')).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Rearrange widgets" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Expand work widgets" }));
  expect(view.container.querySelector("aside")).toHaveStyle({ width: "360px" });
  expect(screen.getByText("Live widgets")).toBe(content);
  expect(content).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Collapse work widgets" }),
  ).toHaveAttribute("aria-expanded", "true");
  expect(
    view.container.querySelector(".work-widget-dock")?.querySelector(
      "[role='toolbar']",
    ),
  ).toBeNull();
  expect(
    within(screen.getByRole("banner")).getByRole("button", {
      name: "Collapse work widgets",
    }),
  ).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("renders the cards without a bottom layout action or widget manager", () => {
  const view = render(<WorkspaceWidgetDock sessionId="session" />);
  const dock = view.container.querySelector<HTMLElement>(".work-widget-dock")!;
  expect(within(dock).getByText("Live widgets")).toBeInTheDocument();
  expect(dock.querySelector(".work-widget-actions")).toBeNull();
  expect(within(dock).queryByRole("toolbar")).toBeNull();
  expect(within(dock).queryByRole("button")).toBeNull();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
