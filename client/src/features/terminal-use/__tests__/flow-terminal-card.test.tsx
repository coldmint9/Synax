import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../shared/state/shellStore";

vi.mock("../../../adapters/transport/terminalUse", () => ({
  terminalUseApi: { list: vi.fn(), get: vi.fn(), read: vi.fn(), lease: vi.fn() },
}));

const { FlowCardView } = await import("../../flow/ui/cards/registry");
const { resetTerminalUseStore } = await import("../terminal-use-store");
import type { FlowCard } from "../../flow/data/flow-types";

beforeEach(() => {
  resetTerminalUseStore();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("flow terminal card", () => {
  it("renders a resolved terminal from the ledger without asking the host", async () => {
    const card: FlowCard = {
      cardId: "terminal:t1:tu_1",
      kind: "terminal",
      threadId: "t1",
      revision: 2,
      state: "resolved",
      resolution: "exited",
      data: {
        projectId: "p1",
        sessionId: "tu_1",
        terminalId: "pty_1",
        title: "ops@web-01",
        subtitle: "ssh · 10.0.8.12",
        transport: "ssh",
        state: "exited",
        leaseOwner: "agent",
      },
    };
    render(<FlowCardView card={card} />);
    const article = document.querySelector("[data-terminal-session='tu_1']") as HTMLElement;
    expect(article.dataset.state).toBe("exited");
    expect(article.dataset.transport).toBe("ssh");
    expect(screen.getByText("ops@web-01")).toBeTruthy();
    expect(screen.getByText("已结束")).toBeTruthy();
    
    expect(screen.queryByRole("button", { name: "接管" })).toBeNull();
    const { terminalUseApi } = await import("../../../adapters/transport/terminalUse");
    expect(terminalUseApi.get).not.toHaveBeenCalled();
    expect(terminalUseApi.read).not.toHaveBeenCalled();
  });
});
