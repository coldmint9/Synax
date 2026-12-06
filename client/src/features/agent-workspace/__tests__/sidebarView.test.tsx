import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { SIDEBAR_VIEW_STORAGE_KEY, useSidebarView } from "../sidebarView";


function ViewSwitch({ name }: { name: string }) {
  const [view, setView] = useSidebarView();
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={view === "workspace"}
      onClick={() => setView(view === "workspace" ? "sessions" : "workspace")}
    >
      {view}
    </button>
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("sidebar view preference", () => {
  it("moves every mounted switch at once, like a reload would", () => {
    
    render(
      <>
        <ViewSwitch name="rail" />
        <ViewSwitch name="page" />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "rail" }));

    expect(screen.getByRole("button", { name: "rail" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "page" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)).toBe("workspace");
  });

  it("starts from the stored view and switches back for both", () => {
    window.localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, "workspace");
    render(
      <>
        <ViewSwitch name="rail" />
        <ViewSwitch name="page" />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "page" }));

    for (const name of ["rail", "page"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(screen.getByRole("button", { name })).toHaveTextContent("sessions");
    }
    expect(window.localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)).toBe("sessions");
  });
});
