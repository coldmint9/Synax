import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SuperGraph, SuperNode } from "../../../../../packages/contracts/super-coding";
import { SuperDagCard } from "./SuperDagCard";
import { superCodingApi } from "../../../adapters/transport/super-coding";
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

const getGraph = vi.mocked(superCodingApi.getGraph);
const sendCommand = vi.mocked(superCodingApi.sendCommand);

const baseNode: SuperNode = {
  id: "root",
  title: "任务拆解",
  taskType: "design",
  objective: "拆解",
  deliverable: "三条链路",
  acceptance: ["拆解出可并行链路"],
  scope: [],
  status: "completed",
  depth: 0,
  model: "claude-opus-4.5",
  effort: "high",
  childSessionId: null,
  messages: 0,
  summary: "契约先行",
  error: null,
  createdAt: "2026-10-29T00:00:00.000Z",
  updatedAt: "2026-10-29T00:00:00.000Z",
};

function graph(nodes: SuperNode[]): SuperGraph {
  return {
    id: "super:s1",
    sessionId: "s1",
    rev: 1,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 5,
    nodes,
    edges: [{ id: "root-impl", from: "root", to: "impl", kind: "dependency", count: 0 }],
    verifyNodeId: null,
    createdAt: "2026-10-29T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z",
  };
}

describe("SuperDagCard", () => {
  beforeEach(() => {
    getGraph.mockReset();
    sendCommand.mockReset();
    useSessionWorkspaceStore.setState({ sessions: {} });
  });

  it("shows the concurrency in use against the graph limit", async () => {
    getGraph.mockResolvedValue({
      graph: graph([
        { ...baseNode, id: "a", title: "运行中", status: "running", depth: 1 },
        { ...baseNode, id: "b", title: "等授权", status: "waiting_permission", depth: 1 },
        { ...baseNode, id: "c", title: "排队", status: "queued", depth: 1 },
      ]),
    });
    render(<SuperDagCard sessionId="s1" defaultOpen />);

    
    expect(await screen.findByText("并发 2/5")).toBeTruthy();
  });

  it("clamps a graph persisted under a larger limit to the contract ceiling", async () => {
    const wide = graph([
      { ...baseNode, id: "a", title: "运行中", status: "running", depth: 1 },
    ]);
    wide.maxConcurrent = 9;
    getGraph.mockResolvedValue({ graph: wide });
    render(<SuperDagCard sessionId="s1" defaultOpen />);

    
    
    expect(await screen.findByText("并发 1/9")).toBeTruthy();
  });

  it("renders nothing until the main agent plans a graph", async () => {
    getGraph.mockResolvedValue({ graph: null });
    const { container } = render(<SuperDagCard sessionId="s1" defaultOpen />);
    await waitFor(() => expect(getGraph).toHaveBeenCalled());
    expect(container.querySelector('[aria-label="编排图"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /编排/ })).toBeNull();
  });

  it("opens the node's subagent conversation instead of a detail page", async () => {
    getGraph.mockResolvedValue({
      graph: graph([
        baseNode,
        {
          ...baseNode,
          id: "impl",
          title: "实现 graph 领域层",
          taskType: "implement",
          status: "running",
          depth: 1,
          scope: ["services/local-node"],
          childSessionId: "child-impl",
        },
      ]),
    });
    render(<SuperDagCard sessionId="s1" defaultOpen />);

    const node = await screen.findByRole("button", { name: /实现 graph 领域层/ });
    fireEvent.click(node);

    expect(useSessionWorkspaceStore.getState().sessions.s1?.subagent).toEqual({
      sessionId: "child-impl",
      title: "实现 graph 领域层",
    });
    
    expect(screen.queryByText("← 返回")).toBeNull();
    expect(screen.queryByRole("tab", { name: "交付" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "路由" })).toBeNull();
  });

  it("tones node status and edges from theme tokens so dark chrome stays readable", async () => {
    const toned = graph([
      { ...baseNode, id: "ms", title: "运行中", status: "running", depth: 1 },
      { ...baseNode, id: "auth", title: "等授权", status: "waiting_permission", depth: 2 },
      { ...baseNode, id: "boom", title: "失败", status: "failed", depth: 1 },
    ]);
    toned.edges = [{ id: "ms-auth", from: "ms", to: "auth", kind: "message", count: 1 }];
    getGraph.mockResolvedValue({ graph: toned });

    const { container } = render(<SuperDagCard sessionId="s1" defaultOpen />);
    const nodes = await screen.findAllByRole("button", {
      name: /运行中|等授权|失败/,
    });

    
    const fixedPalette =
      /(?:bg|text|border|ring)-(?:emerald|amber|rose|zinc|slate|gray)-\d{2,3}/;
    for (const node of nodes) expect(node.className).not.toMatch(fixedPalette);
    expect(nodes.map((node) => node.className).join(" ")).toMatch(/bg-success\/10/);

    
    const edge = container.querySelector(".super-dag-graph svg path");
    expect(edge?.getAttribute("stroke")).toBe("var(--super-dag-edge-message)");
  });

  it("keeps a node without a child session inert", async () => {
    getGraph.mockResolvedValue({
      graph: graph([{ ...baseNode, id: "impl", title: "实现", depth: 1 }]),
    });
    render(<SuperDagCard sessionId="s1" defaultOpen />);

    const node = await screen.findByRole("button", { name: /实现/ });
    expect((node as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(node);
    expect(useSessionWorkspaceStore.getState().sessions.s1?.subagent).toBeUndefined();
  });

  it("steps the inspection modal aside when a node opens its conversation", async () => {
    getGraph.mockResolvedValue({
      graph: graph([
        {
          ...baseNode,
          id: "impl",
          title: "实现",
          status: "running",
          depth: 1,
          childSessionId: "child-impl",
        },
      ]),
    });
    render(<SuperDagCard sessionId="s1" defaultOpen />);
    await screen.findByRole("region", { name: "编排图" });

    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    await screen.findByRole("dialog", { name: "编排图检视" });
    fireEvent.click(screen.getAllByRole("button", { name: /实现/ }).at(-1)!);

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编排图检视" })).toBeNull(),
    );
    expect(useSessionWorkspaceStore.getState().sessions.s1?.subagent).toEqual({
      sessionId: "child-impl",
      title: "实现",
    });
  });

  it("states the consequence before clearing and removes the graph on success", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    sendCommand.mockResolvedValue({ ok: true });
    render(<SuperDagCard sessionId="s1" defaultOpen />);
    await screen.findByRole("region", { name: "编排图" });

    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    const dialog = await screen.findByRole("alertdialog", { name: "清空编排数据" });
    expect(dialog.textContent).toContain("运行中的子代理会停止");
    expect(dialog.textContent).toContain("子代理对话会保留");

    fireEvent.click(screen.getByRole("button", { name: "确认清空" }));
    await waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith("s1", { kind: "graph.clear", runId: "super:s1" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "编排图" })).toBeNull(),
    );
  });

  it("keeps the graph and reports a refused clear", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    sendCommand.mockResolvedValue({
      ok: false,
      code: "WRITE_FAILED",
      message: "存储离线",
    });
    render(<SuperDagCard sessionId="s1" defaultOpen />);
    await screen.findByRole("region", { name: "编排图" });

    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清空" }));

    expect((await screen.findByRole("status")).textContent).toBe("存储离线");
    expect(screen.getByRole("region", { name: "编排图" })).toBeTruthy();
  });

  it("starts as one compact row and expands into the full card", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<SuperDagCard sessionId="s1" />);
    const row = await screen.findByRole("button", { name: /编排 · 1 节点/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "编排图" })).toBeNull();

    fireEvent.click(row);
    expect(await screen.findByRole("region", { name: "编排图" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /任务拆解/ })).toBeTruthy();
  });

  it("keeps graph-level controls and the list view out of the card", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<SuperDagCard sessionId="s1" defaultOpen />);
    await screen.findByRole("region", { name: "编排图" });

    expect(screen.queryByRole("button", { name: "停止编排" })).toBeNull();
    expect(screen.queryByRole("button", { name: "归档并终验" })).toBeNull();
    expect(screen.queryByRole("group", { name: "视图" })).toBeNull();
    expect(screen.queryByRole("button", { name: "列表" })).toBeNull();
    expect(screen.queryByRole("list", { name: "节点列表" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全屏" })).toBeNull();
  });

  it("inspects the graph in a modal that the close button dismisses", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<SuperDagCard sessionId="s1" defaultOpen />);
    await screen.findByRole("region", { name: "编排图" });
    expect(screen.queryByRole("dialog", { name: "编排图检视" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    const dialog = await screen.findByRole("dialog", { name: "编排图检视" });
    expect(dialog).toBeTruthy();
    
    expect(screen.getAllByRole("button", { name: /任务拆解/ })).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "关闭编排图检视" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编排图检视" })).toBeNull(),
    );
  });

  it("closes the inspection modal with Escape", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<SuperDagCard sessionId="s1" defaultOpen />);
    await screen.findByRole("region", { name: "编排图" });

    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    await screen.findByRole("dialog", { name: "编排图检视" });

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编排图检视" })).toBeNull(),
    );
  });

  it("keeps the inspection modal open when Escape cancels the clear confirmation", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<SuperDagCard sessionId="s1" defaultOpen />);
    await screen.findByRole("region", { name: "编排图" });

    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    await screen.findByRole("dialog", { name: "编排图检视" });
    fireEvent.click(screen.getAllByRole("button", { name: "清空" }).at(-1)!);
    await screen.findByRole("alertdialog", { name: "清空编排数据" });

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: "清空编排数据" })).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "编排图检视" })).toBeTruthy();
  });
});
