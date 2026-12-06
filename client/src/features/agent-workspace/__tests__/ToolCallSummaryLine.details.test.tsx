import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ToolCallSummaryLine } from "../ToolCallSummaryLine";
import type { ToolCallView } from "../buildInterleavedTurns";











function trigger(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".bui-tool-trigger");
  if (!element) throw new Error("tool row trigger is missing");
  return element;
}

const INPUT = `{"path":"src/app.ts"}`;
const OUTPUT = "line of output";


function savedCall(overrides: Partial<ToolCallView> = {}): ToolCallView {
  return {
    id: "call-1",
    sessionId: "session-1",
    toolId: "file.read",
    inputSummary: INPUT,
    outputSummary: OUTPUT,
    status: "completed",
    category: "read",
    duration: "12ms",
    mutability: "read",
    ...overrides,
  };
}

function openRow() {
  const toggle = trigger();
  fireEvent.click(toggle);
  return toggle;
}

describe("tool call details", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("paints no body until the row is expanded", () => {
    const { container } = render(<ToolCallSummaryLine call={savedCall()} />);
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".bui-tool-details")).toBeNull();
  });

  it("paints the record's own input and output once the row is expanded", async () => {
    const { container } = render(<ToolCallSummaryLine call={savedCall()} />);
    openRow();
    await waitFor(() =>
      expect(container.querySelector(".bui-tool-details")).not.toBeNull(),
    );
    expect(container.querySelector(".bui-tool-details")).toHaveTextContent(OUTPUT);
    expect(container.querySelectorAll(".bui-tool-details pre").length).toBeGreaterThan(0);
  });

  it("keeps the same body when the row is closed and reopened", async () => {
    const { container } = render(<ToolCallSummaryLine call={savedCall()} />);
    openRow();
    await waitFor(() =>
      expect(container.querySelector(".bui-tool-details")).toHaveTextContent(OUTPUT),
    );
    openRow();
    await waitFor(() => expect(trigger()).toHaveAttribute("aria-expanded", "false"));
    openRow();
    await waitFor(() =>
      expect(container.querySelector(".bui-tool-details")).toHaveTextContent(OUTPUT),
    );
  });

  it("keeps each row's body its own", async () => {
    render(
      <>
        <ToolCallSummaryLine call={savedCall()} />
        <ToolCallSummaryLine
          call={savedCall({ id: "call-2", outputSummary: "second output" })}
        />
      </>,
    );
    const triggers = document.querySelectorAll<HTMLElement>(".bui-tool-trigger");
    expect(triggers).toHaveLength(2);
    fireEvent.click(triggers[0]);
    await waitFor(() => expect(document.body).toHaveTextContent(OUTPUT));
    
    expect(document.body).not.toHaveTextContent("second output");
    fireEvent.click(triggers[1]);
    await waitFor(() => expect(document.body).toHaveTextContent("second output"));
    expect(document.body).toHaveTextContent(OUTPUT);
  });
});
