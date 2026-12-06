import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useShellStore, type ProjectSummary } from "../../../../shared/state/shellStore";
import { useFlowStore } from "../../data/flow-store";
import { Composer } from "../Composer";

const projects = [
  { id: "p1", name: "智能客服" },
  { id: "p2", name: "ukpp" },
] as unknown as ProjectSummary[];

const noop = () => {};

function mount(channelId: string, defaultProjectId = "p1") {
  return render(
    <Composer channelId={channelId} defaultProjectId={defaultProjectId} placeholder="说点什么" onSend={noop} />,
  );
}

function trigger() {
  return screen.getByRole("button", { name: /目标工作区/ });
}

function pick(label: string) {
  fireEvent.click(trigger());
  fireEvent.click(screen.getByRole("option", { name: label }));
}

beforeEach(() => {
  cleanup();
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ projects, preferences: { ...s.preferences, locale: "zh" } }));
});

describe("scope picker memory", () => {
  
  
  it("keeps the chosen project after the window is left and reopened", () => {
    const first = mount("c1");
    pick("ukpp");
    expect(trigger().textContent).toBe("ukpp");
    expect(trigger().hasAttribute("data-set")).toBe(true);

    first.unmount();
    mount("c1");
    expect(trigger().textContent).toBe("ukpp");
    expect(trigger().hasAttribute("data-set")).toBe(true);
  });

  it("shows 自动 for a channel that never picked a project", () => {
    mount("c2");
    expect(trigger().textContent).toBe("自动");
    expect(trigger().hasAttribute("data-set")).toBe(false);
  });

  it("keeps each channel's own choice instead of leaking it across windows", () => {
    const c1 = mount("c1");
    pick("ukpp");
    c1.unmount();

    mount("c2");
    expect(trigger().textContent).toBe("自动");
    pick("智能客服");
    expect(trigger().textContent).toBe("智能客服");
    cleanup();

    mount("c2");
    expect(trigger().textContent).toBe("智能客服");
    cleanup();

    mount("c1");
    expect(trigger().textContent).toBe("ukpp");
  });

  it("remembers an explicit return to 自动", () => {
    const first = mount("c1");
    pick("ukpp");
    pick("自动");
    expect(trigger().textContent).toBe("自动");
    expect(trigger().hasAttribute("data-set")).toBe(false);

    first.unmount();
    mount("c1");
    expect(trigger().textContent).toBe("自动");
    expect(trigger().hasAttribute("data-set")).toBe(false);
  });
});
