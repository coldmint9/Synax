import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { WorkbenchMainHeader } from "../WorkbenchMainHeader";
import { useWorkbenchMainView } from "../useWorkbenchMainView";

function Harness() {
  const location = useLocation();
  const { view } = useWorkbenchMainView();
  return (
    <>
      <output data-testid="location">{location.pathname + location.search}</output>
      <output data-testid="view">{view}</output>
      <WorkbenchMainHeader title="对话" />
    </>
  );
}

function mount(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Harness />
    </MemoryRouter>,
  );
}

afterEach(() => cleanup());

describe("workbench main header view", () => {
  it("ignores ?view=board, keeps the selected session, and does not offer a board switch", () => {
    mount("/projects/p1/sessions?session=s1&view=board");
    expect(screen.getByTestId("view")).toHaveTextContent("chat");
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/p1/sessions?session=s1&view=board",
    );
    expect(screen.getByTestId("workbench-main-head")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "看板" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "对话" })).not.toBeInTheDocument();
    expect(screen.getByTestId("location")).not.toHaveTextContent("kanban");
  });

  it("renders nothing when the title, subtitle, and faces are all empty", () => {
    render(
      <MemoryRouter initialEntries={["/projects/p1/sessions/new"]}>
        <WorkbenchMainHeader title="" />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("workbench-main-head")).not.toBeInTheDocument();
  });

  it("keeps a Flow channel selected and stays on conversation when ?view=board is present", () => {
    mount("/flow?channel=g1&view=board");
    expect(screen.getByTestId("view")).toHaveTextContent("chat");
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/flow?channel=g1&view=board",
    );
    expect(screen.queryByRole("button", { name: "看板" })).not.toBeInTheDocument();
    expect(screen.getByTestId("location")).not.toHaveTextContent("kanban");
  });
});
