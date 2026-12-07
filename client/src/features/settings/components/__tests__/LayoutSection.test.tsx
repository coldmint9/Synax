import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  hydrateShellPreferences,
  useShellStore,
} from "../../../../shared/state/shellStore";

vi.mock("../SettingsSelect", () => ({
  SettingsSelect: (props: { "aria-label": string; selectedKey: string; options: { key: string; label: string }[]; onSelectionChange: (key: string) => void }) => (
    <select aria-label={props["aria-label"]} value={props.selectedKey} onChange={event => props.onSelectionChange(event.target.value)}>
      {props.options.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
    </select>
  ),
}));

const { LayoutSection } = await import("../LayoutSection");

describe("LayoutSection", () => {
  beforeEach(() => {
    localStorage.clear();
    useShellStore.setState((state) => ({
      preferences: {
        ...state.preferences,
        locale: "en",
        sessionShowThinking: true,
        busySendStrategy: "queue",
        sessionFoldWorkRuns: true,
        userMessageFontWeight: 450,
      },
    }));
  });

  afterEach(() => {
    cleanup();
    delete (window as Window & { electronAPI?: unknown }).electronAPI;
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, sessionShowThinking: true },
    }));
    localStorage.clear();
  });

  it("keeps queuing by default and restores next-step guidance after reload", () => {
    render(<LayoutSection />);
    const select = screen.getByRole("combobox", { name: "Messages sent during a run" });
    expect(select).toHaveValue("queue");
    fireEvent.change(select, { target: { value: "steer" } });
    act(() => {
      useShellStore.setState(state => ({ preferences: { ...state.preferences, busySendStrategy: "queue" } }));
      hydrateShellPreferences();
    });
    expect(select).toHaveValue("steer");
  });

  it("moves the work-log fold preference into settings", () => {
    render(<LayoutSection />);

    const toggle = screen.getByRole("switch", { name: "Fold work log" });
    expect(useShellStore.getState().preferences.sessionFoldWorkRuns).toBe(true);

    fireEvent.click(toggle);
    expect(useShellStore.getState().preferences.sessionFoldWorkRuns).toBe(
      false,
    );
  });

  it("persists the thinking setting and restores it on reload", () => {
    render(<LayoutSection />);

    const toggle = screen.getByRole("switch", { name: "Show thinking content" });
    expect(useShellStore.getState().preferences.sessionShowThinking).toBe(true);

    fireEvent.click(toggle);
    expect(useShellStore.getState().preferences.sessionShowThinking).toBe(false);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    act(() => {
      useShellStore.setState((state) => ({ preferences: { ...state.preferences, sessionShowThinking: true } }));
      hydrateShellPreferences();
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("enables thinking by default for existing preferences without the new setting", () => {
    localStorage.setItem("rumbling-shell-preferences", JSON.stringify({ locale: "en" }));
    hydrateShellPreferences();
    render(<LayoutSection />);
    expect(screen.getByRole("switch", { name: "Show thinking content" })).toHaveAttribute("aria-checked", "true");
  });

  it("hides the screen-lock switch outside the desktop shell", () => {
    render(<LayoutSection />);
    expect(
      screen.queryByRole("switch", { name: "Keep running when locked" }),
    ).not.toBeInTheDocument();
  });

  it("keeps running after the screen locks and pushes that to the shell", () => {
    const setKeepRunningOnLock = vi.fn(async () => true);
    (window as Window & { electronAPI?: unknown }).electronAPI = {
      setKeepRunningOnLock,
    };
    render(<LayoutSection />);

    const toggle = screen.getByRole("switch", {
      name: "Keep running when locked",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(toggle);

    expect(useShellStore.getState().preferences.keepRunningOnLock).toBe(true);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(setKeepRunningOnLock).toHaveBeenCalledWith(true);
    expect(
      JSON.parse(localStorage.getItem("rumbling-shell-preferences") ?? "{}")
        .keepRunningOnLock,
    ).toBe(true);
  });

  it("restores the screen-lock preference on reload", () => {
    (window as Window & { electronAPI?: unknown }).electronAPI = {
      setKeepRunningOnLock: vi.fn(async () => true),
    };
    localStorage.setItem(
      "rumbling-shell-preferences",
      JSON.stringify({ locale: "en", keepRunningOnLock: true }),
    );
    act(() => hydrateShellPreferences());
    render(<LayoutSection />);
    expect(
      screen.getByRole("switch", { name: "Keep running when locked" }),
    ).toHaveAttribute("aria-checked", "true");
  });

  it("updates the user message font weight with the range control", () => {
    render(<LayoutSection />);

    const slider = screen.getByRole("slider", { name: "Message font weight" });
    expect(slider).toHaveValue("450");
    fireEvent.change(slider, { target: { value: "537" } });
    expect(useShellStore.getState().preferences.userMessageFontWeight).toBe(537);
    expect(screen.getByText("537")).toBeInTheDocument();
  });
});
