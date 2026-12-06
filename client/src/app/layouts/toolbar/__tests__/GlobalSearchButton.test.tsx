import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { GlobalSearchButton } from "../GlobalSearchButton";

beforeEach(() => {
  useShellStore.setState({
    preferences: { ...useShellStore.getState().preferences, locale: "zh" },
  });
});

describe("GlobalSearchButton", () => {
  it("opens the global search from the toolbar without owning its state", () => {
    const listener = vi.fn();
    document.addEventListener("global-search:open", listener);
    render(<GlobalSearchButton />);
    const button = screen.getByRole("button", { name: /搜索（⌘F）/ });
    fireEvent.click(button);
    expect(listener).toHaveBeenCalledTimes(1);
    document.removeEventListener("global-search:open", listener);
  });

  it("announces the shortcut in the current locale", () => {
    useShellStore.setState({
      preferences: { ...useShellStore.getState().preferences, locale: "en" },
    });
    render(<GlobalSearchButton />);
    expect(
      screen.getByRole("button", { name: "Search (⌘F)" }),
    ).toBeInTheDocument();
  });
});
