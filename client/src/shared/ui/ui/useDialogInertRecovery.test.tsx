import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DIALOG_INERT_STALE_MS,
  useDialogInertRecovery,
} from "./useDialogInertRecovery";
import { Dialog } from "./Dialog";

function shell(): HTMLElement {
  const root = document.createElement("div");
  root.id = "app";
  document.body.appendChild(root);
  return root;
}


function isolate(root: HTMLElement) {
  root.setAttribute("inert", "");
  root.setAttribute("aria-hidden", "true");
}

function openDialog(): HTMLElement {
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.appendChild(dialog);
  return dialog;
}

function isolatedShells(): Element[] {
  return Array.from(document.body.children).filter((node) =>
    node.hasAttribute("inert"),
  );
}

describe("useDialogInertRecovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("releases isolation that outlives its dialog", () => {
    const root = shell();
    isolate(root);
    renderHook(() => useDialogInertRecovery());

    act(() => {
      vi.advanceTimersByTime(DIALOG_INERT_STALE_MS + 50);
    });

    expect(root.hasAttribute("inert")).toBe(false);
    expect(root.hasAttribute("aria-hidden")).toBe(false);
    expect(console.warn).toHaveBeenCalledTimes(1);
    const [, report] = vi.mocked(console.warn).mock.calls[0];
    expect(report).toMatchObject({ roots: ["div#app"], openDialogs: 0 });
  });

  it("keeps isolation while a dialog is still open", async () => {
    const root = shell();
    isolate(root);
    const dialog = openDialog();
    renderHook(() => useDialogInertRecovery());

    act(() => {
      vi.advanceTimersByTime(DIALOG_INERT_STALE_MS + 50);
    });

    expect(root.hasAttribute("inert")).toBe(true);
    expect(console.warn).not.toHaveBeenCalled();

    await act(async () => {
      dialog.remove();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(DIALOG_INERT_STALE_MS * 2);
    });
    expect(root.hasAttribute("inert")).toBe(false);
  });

  it("releases on the first press instead of waiting out the window", () => {
    const root = shell();
    isolate(root);
    renderHook(() => useDialogInertRecovery());

    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
    });

    expect(root.hasAttribute("inert")).toBe(false);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("leaves an interactive shell untouched", () => {
    const root = shell();
    renderHook(() => useDialogInertRecovery());

    act(() => {
      vi.advanceTimersByTime(DIALOG_INERT_STALE_MS * 2);
      window.dispatchEvent(new Event("pointerdown"));
    });

    expect(root.attributes).toHaveLength(1);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("leaves a real Headless dialog in charge of the isolation", async () => {
    shell();
    function Shell() {
      useDialogInertRecovery();
      return (
        <Dialog open onClose={() => undefined}>
          <div>panel</div>
        </Dialog>
      );
    }
    const view = render(<Shell />);
    
    expect(isolatedShells().length).toBeGreaterThan(0);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(DIALOG_INERT_STALE_MS * 2);
    });
    expect(isolatedShells().length).toBeGreaterThan(0);
    expect(console.warn).not.toHaveBeenCalled();

    await act(async () => {
      view.unmount();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(DIALOG_INERT_STALE_MS * 2);
    });
    expect(isolatedShells()).toHaveLength(0);
  });
});
