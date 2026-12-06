import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConversationActivityGroup } from "../ConversationActivityGroup";
import { ToolCallSummaryLine } from "../ToolCallSummaryLine";
import type { ToolCallView, TurnContentBlock } from "../buildInterleavedTurns";

function call(
  id: string,
  status: string,
  toolId = "bash",
  category = "shell",
): ToolCallView {
  return {
    id,
    toolId,
    inputSummary: "pnpm test",
    outputSummary: "",
    status,
    category,
    duration: null,
    mutability: "read",
  };
}

function renderGroup(status: string, toolId?: string, category?: string) {
  return render(
    <ConversationActivityGroup
      blocks={[{ type: "tool_call", call: call("tc_1", status, toolId, category) }]}
      working={false}
      streaming={false}
    />,
  );
}

describe("conversation activity group", () => {
  it("slides the clock to where a longer title pushed it", async () => {
    const original = Element.prototype.getBoundingClientRect;
    
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const title = document.querySelector(".session-process-line-track")?.textContent ?? "";
      const left = this.classList.contains("session-process-meta") ? 100 + title.length * 8 : 0;
      return { left, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: left, y: 0 } as DOMRect;
    };
    const meta = (container: HTMLElement) =>
      container.querySelector(".session-process-meta") as HTMLElement;
    const animate = vi.fn().mockReturnValue({ cancel: vi.fn() });
    try {
      const waiting: ToolCallView = {
        ...call("tc_run", "running"),
        execution: { phase: "waiting_model" } as never,
      };
      const { container, rerender } = render(
        <ConversationActivityGroup
          blocks={[{ type: "tool_call", call: waiting }]}
          working
          streaming
        />,
      );
      expect(container.querySelector(".session-process-line")).toHaveTextContent("正在等待模型继续");
      meta(container).animate = animate;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(animate).not.toHaveBeenCalled();

      
      rerender(
        <ConversationActivityGroup
          blocks={[{ type: "tool_call", call: call("tc_run", "running") }]}
          working
          streaming
        />,
      );
      expect(container.querySelector(".session-process-line")).toHaveTextContent("正在执行命令");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(animate).toHaveBeenCalledWith(
        [{ transform: expect.stringMatching(/^translateX\(-?[\d.]+px\)$/) }, { transform: "translateX(0)" }],
        { duration: 200, easing: "cubic-bezier(.2, .7, .3, 1)" },
      );
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });

  it("paints one row for a call announced both before and after it ran", () => {
    
    
    
    const announced: ToolCallView = {
      ...call("tc_announced", "running"),
      modelToolCallId: "call-1",
    };
    const settled: ToolCallView = {
      ...call("tc_settled", "completed"),
      modelToolCallId: "call-1",
      outputSummary: "done",
    };
    const { container } = render(
      <ConversationActivityGroup
        blocks={[
          { type: "tool_call", call: announced },
          { type: "tool_call", call: settled },
        ]}
        working={false}
        streaming={false}
      />,
    );

    fireEvent.click(container.querySelector(".session-process-trigger")!);
    expect(container.querySelectorAll(".bui-tool")).toHaveLength(1);
    expect(screen.getByText("已在终端运行命令")).toBeInTheDocument();
    expect(screen.queryByText("正在终端运行命令")).toBeNull();
  });

  it("does not badge a call that is still pending", () => {
    renderGroup("pending", "mcp.browser.take_screenshot", "");
    expect(screen.getByText("调用了工具")).toBeInTheDocument();
    expect(screen.queryByText("待执行")).toBeNull();
  });

  it("keeps a failure out of the summary line", () => {
    const { container } = renderGroup("failed");
    const trigger = container.querySelector(".session-process-trigger")!;
    expect(trigger).toHaveTextContent("运行了命令");
    expect(trigger).not.toHaveTextContent("失败");
    expect(trigger.querySelector(".bui-status")).toBeNull();
    
    fireEvent.click(trigger);
    expect(container.querySelector(".bui-tool")!).toHaveTextContent("失败");
  });

  it("states a live run on its one line and leaves the records folded", () => {
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: call("tc_live", "running") },
    ];
    const { container } = render(
      <ConversationActivityGroup blocks={blocks} working streaming />,
    );
    const trigger = container.querySelector(".session-process-trigger")!;
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    
    expect(container.querySelector(".bui-tool")).toBeNull();
  });

  it("keeps the list the reader opened open when the run pauses", () => {
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: call("tc_pause", "running") },
    ];
    const { container, rerender } = render(
      <ConversationActivityGroup blocks={blocks} working streaming holdOpen />,
    );
    const trigger = () => container.querySelector(".session-process-trigger")!;
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");

    
    rerender(<ConversationActivityGroup blocks={blocks} working={false} streaming={false} holdOpen />);
    expect(trigger()).toHaveAttribute("aria-expanded", "true");

    
    const settled = render(<ConversationActivityGroup blocks={blocks} working streaming />);
    settled.rerender(
      <ConversationActivityGroup blocks={blocks} working={false} streaming={false} />,
    );
    expect(settled.container.querySelector(".session-process-trigger")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("never opens a settled group that was already collapsed when the run stopped", () => {
    const { container } = render(
      <ConversationActivityGroup
        blocks={[{ type: "tool_call", call: call("tc_old", "completed") }]}
        working={false}
        streaming={false}
        holdOpen
      />,
    );
    expect(container.querySelector(".session-process-trigger")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("keeps the list the reader opened open across the live-to-persisted handover", () => {
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: call("tc_handover", "running") },
    ];
    const live = render(<ConversationActivityGroup blocks={blocks} working streaming />);
    fireEvent.click(live.container.querySelector(".session-process-trigger")!);
    live.unmount();
    const persisted = render(
      <ConversationActivityGroup blocks={blocks} working={false} streaming={false} holdOpen />,
    );
    expect(persisted.container.querySelector(".session-process-trigger")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("marks the list toggle so the transcript keeps its bottom pin", () => {
    const { container } = renderGroup("completed");
    expect(container.querySelector(".session-process-trigger")).toHaveAttribute(
      "data-activity-toggle",
    );
  });

  it("paints no image on a folded record and keeps it for the opened one", () => {
    const blocks: TurnContentBlock[] = [
      {
        type: "tool_call",
        call: {
          ...call("tc_media", "completed", "media.read", "read"),
          contentParts: [{ type: "image", assetId: `asset_${"0".repeat(32)}` }],
        },
      },
    ];
    const { container } = render(
      <ConversationActivityGroup blocks={blocks} working streaming />,
    );
    expect(container.querySelector(".bui-tool-media")).toBeNull();

    fireEvent.click(container.querySelector(".session-process-trigger")!);

    expect(container.querySelector(".bui-tool-media")).not.toBeNull();
  });

  it("keeps the per-call row free of a pending badge", () => {
    render(
      <ToolCallSummaryLine
        call={call("tc_2", "pending", "mcp.browser.take_screenshot", "")}
      />,
    );
    expect(screen.queryByText("待执行")).toBeNull();
  });
  it("keeps the particle for as long as the chip's clock runs", () => {
    const { container, rerender } = render(
      <ConversationActivityGroup
        blocks={[{ type: "tool_call", call: call("tc_done", "completed") }]}
        working
        streaming
      />,
    );
    
    
    const mark = container.querySelector("[data-testid='thinking-state-mark']");
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute("data-intermittent");
    expect(mark?.querySelector("animateMotion, animate")).toBeNull();
    expect(mark).toHaveAttribute("data-live", "true");
    expect(container.querySelector(".session-process-trigger")!.firstElementChild).toBe(mark);
    expect(container.textContent).not.toContain("·");

    rerender(
      <ConversationActivityGroup
        blocks={[{ type: "tool_call", call: call("tc_done", "completed") }]}
        working={false}
        streaming={false}
      />,
    );
    expect(container.querySelector("[data-testid='thinking-state-mark']")).toBeNull();
    expect(container.querySelector(".session-process-trigger")!.firstElementChild).toHaveClass(
      "session-process-summary",
    );
    expect(container.textContent).not.toContain("·");
  });

  it("keeps the live particle only while a call in the chip is still running", () => {
    const { container } = render(
      <ConversationActivityGroup
        blocks={[{ type: "tool_call", call: call("tc_run", "running") }]}
        working
        streaming
      />,
    );
    const mark = container.querySelector("[data-testid='thinking-state-mark']");
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute("data-intermittent");
    expect(mark?.querySelector("animateMotion, animate")).toBeNull();
    expect(mark).toHaveAttribute("data-live", "true");
  });

});
