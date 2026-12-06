import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import {
  DashboardPanel,
  WorkspaceDashboardLayout,
} from "../WorkspaceDashboardLayout";

afterEach(cleanup);

function Dashboard({ showGit = true }: { showGit?: boolean }) {
  return (
    <WorkspaceDashboardLayout>
      {showGit && (
        <DashboardPanel id="git">
          <section className="ws-card" data-open="true">
            <div className="ws-card-head">Git changes</div>
            <div className="ws-card-body">Files</div>
          </section>
        </DashboardPanel>
      )}
      <DashboardPanel id="processes">
        <section className="ws-card" data-open="true">
          <div className="ws-card-head">Processes</div>
          <div className="ws-card-body">Logs</div>
        </section>
      </DashboardPanel>
      <DashboardPanel id="runtime">
        <section className="ws-card" data-open="false">
          <div className="ws-card-head">Runtime</div>
        </section>
      </DashboardPanel>
    </WorkspaceDashboardLayout>
  );
}

const panelIds = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-dashboard-panel]")].map(
    (el) => el.dataset.dashboardPanel,
  );

describe("workspace dashboard layout", () => {
  it("stacks cards in source order without move or resize handles", () => {
    const view = render(<Dashboard />);
    expect(panelIds(view.container)).toEqual(["git", "processes", "runtime"]);
    expect(
      view.container.querySelector(".dashboard-panel-content")?.textContent,
    ).toBe("Git changesFiles");
    expect(view.container.querySelector(".dashboard-panel-grip")).toBeNull();
    expect(view.container.querySelector(".dashboard-panel-resize")).toBeNull();
    expect(view.container.querySelector("[data-dragging]")).toBeNull();
    expect(view.container.querySelector("[data-drop]")).toBeNull();
    expect(view.container.querySelector("[data-sized]")).toBeNull();
  });

  it("renders an optional card where it is declared instead of following a saved layout", () => {
    const view = render(<Dashboard showGit={false} />);
    expect(panelIds(view.container)).toEqual(["processes", "runtime"]);
    view.rerender(<Dashboard />);
    expect(panelIds(view.container)).toEqual(["git", "processes", "runtime"]);
  });
});
