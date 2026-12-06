import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SuperGraph, SuperNode } from "../../../../../packages/contracts/super-coding";
import { SuperWorkflowBoard } from "./SuperWorkflowBoard";
import { superCodingApi } from "../../../adapters/transport/super-coding";
import { useRightPanelHomeStore } from "../state/rightPanelHomeStore";
import { useSessionWorkspaceStore } from "../state/sessionWorkspaceStore";

vi.mock("../../../adapters/transport/super-coding", () => ({
  superCodingApi: {
    getGraph: vi.fn(),
    sendCommand: vi.fn(),
  },
}));

vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: () => () => {},
}));

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "zh", t: (key: string) => key }),
}));

const getGraph = vi.mocked(superCodingApi.getGraph);
const sendCommand = vi.mocked(superCodingApi.sendCommand);

const baseNode: SuperNode = {
  id: "impl",
  title: "实现补丁",
  taskType: "implement",
  objective: "把网关改到 session tail",
  deliverable: "改动",
  acceptance: [],
  scope: [],
  status: "running",
  depth: 0,
  model: "",
  effort: "high",
  childSessionId: "child-impl",
  messages: 0,
  summary: "正在改写推送路径",
  error: null,
  createdAt: "2026-11-19T00:00:00.000Z",
  updatedAt: "2026-11-19T00:08:00.000Z",
};

function liveGraph(): SuperGraph {
  return {
    id: "super:s1:2",
    sessionId: "s1",
    title: "gateway-session-tail",
    rev: 2,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 5,
    nodes: [
      baseNode,
      {
        ...baseNode,
        id: "verify",
        title: "验证",
        taskType: "verify",
        status: "queued",
        childSessionId: null,
        summary: null,
        stageId: "verify",
      },
    ],
    edges: [],
    stages: [
      { id: "build", title: "Build", nodeIds: ["impl"], status: "running" },
      { id: "verify", title: "Verify", nodeIds: ["verify"], status: "pending" },
    ],
    verifyNodeId: null,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:16:00.000Z",
  };
}

describe("SuperWorkflowBoard", () => {
  beforeEach(() => {
    getGraph.mockReset();
    sendCommand.mockReset();
    sendCommand.mockResolvedValue({ ok: true, graph: { ...liveGraph(), phase: "stopped" } });
    useSessionWorkspaceStore.setState({ sessions: {} });
    useRightPanelHomeStore.setState({
      tab: "widgets",
      focusRunId: null,
      expandToken: 0,
    });
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T00:16:49.000Z"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows live duration, status and a two-step stop on the list", async () => {
    const run = liveGraph();
    getGraph.mockResolvedValue({ graph: run, runs: [run] });
    render(<SuperWorkflowBoard sessionId="s1" />);

    expect(await screen.findByRole("heading", { name: "后台任务" })).toBeTruthy();
    expect(screen.getByText("gateway-session-tail")).toBeTruthy();
    expect(screen.getByText("16分49秒")).toBeTruthy();
    expect(screen.getByText("执行中")).toBeTruthy();
    expect(screen.getByText("下一步 Verify")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(sendCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认停止" }));
    await waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("s1", {
        kind: "graph.stop",
        runId: "super:s1:2",
      }),
    );
  });

  it("keeps Stop on a failed run that still owns a live child", async () => {
    const run = liveGraph();
    run.phase = "failed";
    run.phaseError = "Node verify failed: boom";
    getGraph.mockResolvedValue({ graph: run, runs: [run] });
    sendCommand.mockResolvedValue({
      ok: true,
      graph: {
        ...run,
        nodes: run.nodes.map((node) =>
          node.id === "impl"
            ? { ...node, status: "failed", error: "boom" }
            : node,
        ),
      },
    });
    render(<SuperWorkflowBoard sessionId="s1" />);

    expect(await screen.findByText("Node verify failed: boom")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    fireEvent.click(screen.getByRole("button", { name: "确认停止" }));
    await waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("s1", {
        kind: "graph.stop",
        runId: "super:s1:2",
      }),
    );
  });

  it("opens the run's own tasks inside the card instead of a second page", async () => {
    const run = liveGraph();
    getGraph.mockResolvedValue({ graph: run, runs: [run] });
    const { container } = render(<SuperWorkflowBoard sessionId="s1" />);

    const card = await screen.findByRole("button", { name: /gateway-session-tail/ });
    expect(card.getAttribute("aria-expanded")).toBe("false");
    
    
    expect(screen.queryByRole("button", { name: /实现补丁/ })).toBeNull();

    fireEvent.click(card);
    expect(card.getAttribute("aria-expanded")).toBe("true");
    
    expect(screen.queryByRole("heading", { name: "gateway-session-tail" })).toBeNull();
    expect(
      Array.from(container.querySelectorAll(".super-flow-group header b")).map(
        (group) => group.textContent,
      ),
    ).toEqual(["Build", "Verify"]);
    expect(screen.getByRole("button", { name: /实现补丁/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /实现补丁/ }));
    expect(useSessionWorkspaceStore.getState().sessions.s1?.subagent).toEqual({
      sessionId: "child-impl",
      title: "实现补丁",
    });

    fireEvent.click(card);
    expect(card.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /实现补丁/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "后台任务" })).toBeTruthy();
  });
});
