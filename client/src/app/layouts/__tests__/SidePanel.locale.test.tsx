import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useShellStore } from "../../../shared/state/shellStore";
import { SidePanel } from "../SidePanel";
import type { ActivityPanel } from "../ActivityBar";

function setLocale(locale: "zh" | "en") {
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale },
  }));
}


function panelTitle(activePanel: ActivityPanel): string {
  const view = render(
    <SidePanel
      activePanel={activePanel}
      open
      position="right"
      onClose={() => {}}
      onFlipPosition={() => {}}
    />,
  );
  const title = view.container.querySelector(".sp-title")?.textContent ?? "";
  view.unmount();
  return title;
}

describe("side panel names", () => {
  it("spells every panel in the locale in use", () => {
    setLocale("zh");
    expect(
      (["sessions", "git"] as const).map(panelTitle),
    ).toEqual(["工作", "Git"]);

    setLocale("en");
    expect(
      (["sessions", "git"] as const).map(panelTitle),
    ).toEqual(["Work", "Git"]);
  });
});
