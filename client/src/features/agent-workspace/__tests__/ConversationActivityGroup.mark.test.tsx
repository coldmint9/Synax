import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConversationActivityGroup } from "../ConversationActivityGroup";
import type { ToolCallView, TurnContentBlock } from "../buildInterleavedTurns";

function call(id: string, status: string): ToolCallView {
  return {
    id,
    toolId: "bash",
    inputSummary: "pnpm test",
    outputSummary: "",
    status,
    category: "shell",
    duration: null,
    mutability: "read",
  };
}

const blocks: TurnContentBlock[] = [{ type: "tool_call", call: call("tc_1", "running") }];
const finished: TurnContentBlock[] = [
  { type: "tool_call", call: call("tc_1", "completed") },
];

function mark(container: HTMLElement) {
  return container.querySelector(".session-process-symbol");
}





function lead(container: HTMLElement) {
  return container.querySelector(".session-process-trigger")?.firstElementChild;
}

describe("activity group state mark", () => {
  it("keeps a saved, finished group free of the mark", () => {
    const { container } = render(
      <ConversationActivityGroup blocks={finished} working={false} streaming={false} />,
    );
    expect(mark(container)).toBeNull();
    expect(lead(container)).toHaveClass("session-process-summary");
  });

  it("drops the mark the moment the run ends", () => {
    const { container, rerender } = render(
      <ConversationActivityGroup blocks={blocks} working streaming />,
    );
    expect(mark(container)).toHaveAttribute("data-live", "true");

    rerender(
      <ConversationActivityGroup blocks={finished} working={false} streaming={false} />,
    );
    expect(mark(container)).toBeNull();
    expect(lead(container)).toHaveClass("session-process-summary");
  });

  it("restores the mark when work resumes", () => {
    const { container, rerender } = render(
      <ConversationActivityGroup blocks={blocks} working streaming />,
    );
    rerender(
      <ConversationActivityGroup blocks={finished} working={false} streaming={false} />,
    );
    rerender(<ConversationActivityGroup blocks={blocks} working streaming />);

    expect(mark(container)).toHaveAttribute("data-live", "true");
    expect(lead(container)).toBe(mark(container));
  });
});
