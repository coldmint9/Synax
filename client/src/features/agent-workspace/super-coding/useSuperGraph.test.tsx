import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SuperGraph, SuperNode } from "../../../../../packages/contracts/super-coding";
import { useSuperGraph } from "./useSuperGraph";
import { superCodingApi } from "../../../adapters/transport/super-coding";

const bus = vi.hoisted(() => ({
  handlers: {} as Record<string, (event: MessageEvent) => void>,
}));

vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: (sub: { events?: Record<string, (event: MessageEvent) => void> }) => {
    Object.assign(bus.handlers, sub.events ?? {});
    return () => {};
  },
}));

vi.mock("../../../adapters/transport/super-coding", () => ({
  superCodingApi: {
    getGraph: vi.fn(),
    sendCommand: vi.fn(),
  },
}));

const getGraph = vi.mocked(superCodingApi.getGraph);
const sendCommand = vi.mocked(superCodingApi.sendCommand);

const baseNode: SuperNode = {
  id: "root",
  title: "任务拆解",
  taskType: "design",
  objective: "拆解",
  deliverable: "链路",
  acceptance: [],
  scope: [],
  status: "completed",
  depth: 0,
  model: "m",
  effort: "high",
  childSessionId: null,
  messages: 0,
  summary: null,
  error: null,
  createdAt: "2026-10-29T00:00:00.000Z",
  updatedAt: "2026-10-29T00:00:00.000Z",
};

function graph(nodes: SuperNode[], rev = 1): SuperGraph {
  return {
    id: "super:s1",
    sessionId: "s1",
    rev,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 5,
    nodes,
    edges: [],
    verifyNodeId: null,
    createdAt: "2026-10-29T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z",
  };
}

function Probe() {
  const { graph: current, loading, error, sendCommand } = useSuperGraph("s1");
  return (
    <div>
      <span data-testid="rev">{current?.rev ?? "none"}</span>
      <span data-testid="phase">{current?.phase ?? "none"}</span>
      <span data-testid="nodes">{current?.nodes.length ?? 0}</span>
      <span data-testid="loading">{String(loading)}</span>
      <span data-testid="error">{error ?? ""}</span>
      <button
        type="button"
        onClick={() => void sendCommand({ kind: "graph.clear" })}
      >
        clear
      </button>
    </div>
  );
}

function emit(type: string, patch: unknown, sessionId = "s1") {
  const handler = bus.handlers[type];
  expect(handler).toBeTruthy();
  act(() => {
    handler({ data: JSON.stringify({ sessionId, patch }) } as MessageEvent);
  });
}

describe("useSuperGraph", () => {
  beforeEach(() => {
    getGraph.mockReset();
    sendCommand.mockReset();
    bus.handlers = {};
  });

  it("applies a node delta without refetching", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("nodes").textContent).toBe("1"));

    emit("super.nodes", {
      rev: 2,
      nodes: [baseNode, { ...baseNode, id: "impl", title: "实现", depth: 1 }],
      edges: [],
    });
    expect(screen.getByTestId("nodes").textContent).toBe("2");
    expect(screen.getByTestId("rev").textContent).toBe("2");
    expect(screen.getByTestId("phase").textContent).toBe("running");
    expect(getGraph).toHaveBeenCalledTimes(1);
  });

  it("applies the terminal phase carried by a node delta", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode], 5) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("5"));

    emit("super.nodes", {
      rev: 6,
      phase: "done",
      verifyNodeId: "verify",
      nodes: [{ ...baseNode, id: "verify", status: "completed" }],
      edges: [],
    });
    expect(screen.getByTestId("phase").textContent).toBe("done");
  });

  it("ignores a delta older than the current revision", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode], 5) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("5"));

    emit("super.nodes", { rev: 3, nodes: [], edges: [] });
    expect(screen.getByTestId("nodes").textContent).toBe("1");
    expect(screen.getByTestId("rev").textContent).toBe("5");
  });

  it("replaces the graph from a snapshot event", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("nodes").textContent).toBe("1"));

    emit("super.snapshot", {
      graph: graph([{ ...baseNode, id: "verify", status: "running" }], 4),
    });
    expect(screen.getByTestId("rev").textContent).toBe("4");
    expect(screen.getByTestId("nodes").textContent).toBe("1");
  });

  it("does not let an older snapshot overwrite a newer terminal graph", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode], 5) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("5"));

    emit("super.snapshot", {
      graph: { ...graph([{ ...baseNode, id: "verify", status: "completed" }], 8), phase: "done" },
    });
    emit("super.snapshot", {
      graph: graph([baseNode], 7),
    });
    expect(screen.getByTestId("rev").textContent).toBe("8");
    expect(screen.getByTestId("phase").textContent).toBe("done");
  });

  it("reports transport failures instead of dropping them", async () => {
    getGraph.mockRejectedValue(new Error("offline"));
    render(<Probe />);
    expect(await screen.findByText("offline")).toBeTruthy();
  });

  it("drops the graph when the runtime reports it cleared", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("nodes").textContent).toBe("1"));

    emit("super.cleared", { graphId: "super:s1" });
    expect(screen.getByTestId("nodes").textContent).toBe("0");
    expect(screen.getByTestId("rev").textContent).toBe("none");
  });

  it("refetches when a node's own child session changes", async () => {
    const child: SuperNode = {
      ...baseNode,
      id: "impl",
      childSessionId: "child-1",
      status: "running",
    };
    getGraph.mockResolvedValue({ graph: graph([child], 2) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("2"));

    getGraph.mockResolvedValue({
      graph: graph([{ ...child, status: "failed" }], 3),
    });
    emit("session_changed", { status: "failed" }, "child-1");

    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("3"));
    expect(getGraph).toHaveBeenCalledTimes(2);
  });

  it("ignores a child heartbeat that cannot move a node", async () => {
    const child: SuperNode = {
      ...baseNode,
      id: "impl",
      childSessionId: "child-1",
      status: "running",
    };
    getGraph.mockResolvedValue({ graph: graph([child], 2) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("2"));

    
    emit(
      "session_changed",
      { sessionMetadata: { subagentTask: { state: "running", phase: "running" } } },
      "child-1",
    );

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getGraph).toHaveBeenCalledTimes(1);
  });

  it("keeps the card body while a background refresh is in flight", async () => {
    const child: SuperNode = {
      ...baseNode,
      id: "impl",
      childSessionId: "child-1",
      status: "running",
    };
    getGraph.mockResolvedValue({ graph: graph([child], 2) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("2"));

    let release: (() => void) | undefined;
    getGraph.mockImplementation(
      () => new Promise((resolve) => { release = () => resolve({ graph: graph([child], 3) }); }),
    );
    emit("session_changed", { status: "running" }, "child-1");

    
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.getByTestId("loading").textContent).toBe("false");
    expect(screen.getByTestId("rev").textContent).toBe("2");

    act(() => release?.());
    await waitFor(() => expect(screen.getByTestId("rev").textContent).toBe("3"));
  });

  it("ignores a change from a session the graph does not own", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("nodes").textContent).toBe("1"));

    emit("session_changed", { status: "failed" }, "someone-else");

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getGraph).toHaveBeenCalledTimes(1);
  });

  it("drops the graph immediately after a successful clear command", async () => {
    getGraph.mockResolvedValue({ graph: graph([baseNode]) });
    sendCommand.mockResolvedValue({ ok: true });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId("nodes").textContent).toBe("1"));

    act(() => {
      screen.getByRole("button", { name: "clear" }).click();
    });
    await waitFor(() => expect(screen.getByTestId("nodes").textContent).toBe("0"));
    expect(sendCommand).toHaveBeenCalledWith("s1", { kind: "graph.clear" });
  });
});
