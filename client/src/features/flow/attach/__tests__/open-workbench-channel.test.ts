import { describe, expect, it, vi, beforeEach } from "vitest";
import { consumeFlowOpen } from "../flow-open-target";
import {
  flowChannelPath,
  openWorkbenchFlowChannel,
} from "../open-workbench-channel";
import { useFlowStore } from "../../data/flow-store";
import type { FlowChannelSummary } from "../../data/flow-types";

function summary(channelId: string, kind: FlowChannelSummary["kind"]): FlowChannelSummary {
  return {
    channelId,
    projectId: "p1",
    name: channelId,
    kind,
    headSeq: 1,
    lastPreview: "",
    unread: 0,
    activeThreads: 0,
  };
}

describe("openWorkbenchFlowChannel", () => {
  beforeEach(() => {
    useFlowStore.getState().reset();
  });

  it("builds a /flow deep link and opens a direct chat, not a hidden container", () => {
    expect(flowChannelPath()).toBe("/flow");
    expect(flowChannelPath("d1")).toBe("/flow?channel=d1");
    expect(flowChannelPath("d1", "?session=s1&view=board")).toBe(
      "/flow?channel=d1",
    );
    useFlowStore.getState().setSummaries([summary("d1", "direct"), summary("g1", "group")]);
    const navigate = vi.fn();
    openWorkbenchFlowChannel(navigate, "d1");
    expect(navigate).toHaveBeenCalledWith("/flow?channel=d1");
    expect(consumeFlowOpen()).toEqual({ channelId: "d1" });
    navigate.mockClear();
    openWorkbenchFlowChannel(navigate, "g1");
    expect(navigate).not.toHaveBeenCalled();
    expect(consumeFlowOpen()).toBeNull();
  });
});
