import { describe, expect, it } from "vitest";
import { isThinkingStateLive, thinkingStateForTool } from "../toolThinkingState";

describe("thinkingStateForTool", () => {
  it("leaves completed rows to the tool icon", () => {
    expect(thinkingStateForTool("edit", "completed")).toBeNull();
    expect(thinkingStateForTool("run", "idle")).toBeNull();
  });

  it("maps in-flight work onto the matching motion", () => {
    expect(thinkingStateForTool("edit", "running")).toBe("write");
    expect(thinkingStateForTool("read", "pending")).toBe("read");
    expect(thinkingStateForTool("search", "running")).toBe("read");
    expect(thinkingStateForTool("run", "running")).toBe("act");
    expect(thinkingStateForTool("tool", "running")).toBe("act");
  });

  it("uses wait and error for exceptional states", () => {
    expect(thinkingStateForTool("run", "waiting_permission")).toBe("wait");
    expect(thinkingStateForTool("edit", "failed")).toBe("error");
    expect(thinkingStateForTool("search", "denied")).toBe("error");
  });

  it("treats only in-flight and waiting rows as live", () => {
    expect(isThinkingStateLive("running")).toBe(true);
    expect(isThinkingStateLive("waiting_input")).toBe(true);
    expect(isThinkingStateLive("failed")).toBe(false);
    expect(isThinkingStateLive("completed")).toBe(false);
  });
});
