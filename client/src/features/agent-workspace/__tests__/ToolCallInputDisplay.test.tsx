import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toolCallInputDisplay } from "../toolCallPresentation";
import { ToolCallSummaryLine } from "../ToolCallSummaryLine";
import type { ToolCallView } from "../buildInterleavedTurns";
import { useShellStore } from "../../../shared/state/shellStore";

function titledCall(overrides: Partial<ToolCallView> = {}): ToolCallView {
  return {
    id: "call-1",
    toolId: "bash",
    inputSummary: JSON.stringify({
      actionTitle: "Run the client suite",
      command: "npx vitest run",
    }),
    outputSummary: "ok",
    status: "completed",
    category: "shell",
    duration: null,
    mutability: "read",
    ...overrides,
  };
}

describe("tool call input display", () => {
  beforeEach(() => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, locale: "zh" },
    }));
  });
  afterEach(cleanup);

  it("drops the row title from a complete input summary", () => {
    expect(toolCallInputDisplay(titledCall().inputSummary)).toBe(
      JSON.stringify({ command: "npx vitest run" }),
    );
  });

  it("drops the row title from a summary the runtime truncated", () => {
    const truncated = '{"actionTitle":"Read the migration","path":"docs/a.md","other":';
    expect(toolCallInputDisplay(truncated)).toBe('{"path":"docs/a.md","other":');
  });

  it("leaves an input without a row title untouched", () => {
    const plain = '{"command":"pnpm test"}';
    expect(toolCallInputDisplay(plain)).toBe(plain);
  });

  it("states the title once, on the row, never inside the input block", () => {
    render(<ToolCallSummaryLine call={titledCall()} />);

    
    expect(screen.getByText("Run the client suite")).toBeInTheDocument();
    expect(screen.queryByText(/npx vitest run/)).toBeNull();

    fireEvent.click(screen.getByRole("button"));

    const input = screen.getAllByText(/npx vitest run/)[0];
    expect(input).toBeInTheDocument();
    expect(input.textContent).not.toContain("actionTitle");
    expect(input.textContent).not.toContain("Run the client suite");
  });
});
