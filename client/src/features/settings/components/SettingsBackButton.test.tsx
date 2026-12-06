import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { useShellStore } from "../../../shared/state/shellStore";
import { SettingsBackButton, settingsBackTarget } from "./SettingsBackButton";

function TargetRoute() {
  return <p>target page</p>;
}

beforeEach(() => {
  localStorage.clear();
  useShellStore.setState((state) => ({
    currentProjectId: null,
    preferences: { ...state.preferences, locale: "zh" },
  }));
});

describe("settings back navigation", () => {
  it("returns to the page that opened settings", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: "/projects/p1/git" },
          { pathname: "/settings", state: { returnTo: "/projects/p1/git" } },
        ]}
        initialIndex={1}
      >
        <Routes>
          <Route path="/settings" element={<SettingsBackButton />} />
          <Route path="*" element={<TargetRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "返回上级" }));

    expect(screen.getByText("target page")).toBeInTheDocument();
  });

  it("falls back to the current workspace or home on direct visits", () => {
    expect(settingsBackTarget(undefined, "p1")).toBe("/projects/p1/sessions");
    expect(settingsBackTarget(undefined, null)).toBe("/");
  });

  it("never returns into settings itself or off the app origin", () => {
    expect(settingsBackTarget("/settings?section=account", null)).toBe("/");
    expect(settingsBackTarget("https://example.com", "p1")).toBe("/projects/p1/sessions");
    expect(settingsBackTarget("//example.com", null)).toBe("/");
    expect(settingsBackTarget(42, null)).toBe("/");
  });
});
