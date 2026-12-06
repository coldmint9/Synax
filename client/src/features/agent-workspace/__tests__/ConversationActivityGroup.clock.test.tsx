import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationActivityGroup } from "../ConversationActivityGroup";
import type { TurnContentBlock } from "../buildInterleavedTurns";

const blocks: TurnContentBlock[] = [
  {
    type: "tool_call",
    call: {
      id: "call-1",
      toolId: "bash",
      inputSummary: JSON.stringify({ actionTitle: "Add the pinned flow panel", command: "pnpm test" }),
      outputSummary: "",
      status: "running",
      category: "shell",
      duration: null,
      mutability: "read",
    },
  },
];

function readout(container: HTMLElement) {
  return container.querySelector("[data-testid='session-process-duration']");
}

describe("activity group run clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts the step from its recorded start, not the mount", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:02:10.000Z") });
    const { container } = render(
      <ConversationActivityGroup blocks={blocks} working streaming startedAt="2026-01-01T00:00:00.000Z" />,
    );

    expect(readout(container)).toHaveTextContent("2m10s");
  });

  it("keeps counting after the session is left and reopened", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:10.000Z") });
    const first = render(
      <ConversationActivityGroup blocks={blocks} working streaming startedAt="2026-01-01T00:00:00.000Z" />,
    );
    expect(readout(first.container)).toHaveTextContent("10s");
    first.unmount();

    
    
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    const second = render(
      <ConversationActivityGroup blocks={blocks} working streaming startedAt="2026-01-01T00:00:00.000Z" />,
    );

    expect(readout(second.container)).toHaveTextContent("30s");
  });
});
