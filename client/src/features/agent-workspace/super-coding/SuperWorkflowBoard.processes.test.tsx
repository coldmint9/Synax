import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SuperGraph } from "../../../../../packages/contracts/super-coding";
import type {
  SessionBackgroundProcess,
  SessionEnvironmentSubagent,
} from "../../../adapters/transport/agentRuntime";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { superCodingApi } from "../../../adapters/transport/super-coding";
import { SuperWorkflowBoard, useBackgroundTaskCounts } from "./SuperWorkflowBoard";
import { useSessionWorkspaceStore } from "../state/sessionWorkspaceStore";

vi.mock("../../../adapters/transport/super-coding", () => ({
  superCodingApi: { getGraph: vi.fn(), sendCommand: vi.fn() },
}));

vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listSessionProcesses: vi.fn(),
    stopSessionProcess: vi.fn(),
    deleteSessionProcess: vi.fn(),
    getSessionEnvironmentSubagents: vi.fn(),
  },
}));

vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: () => () => {},
}));

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "zh", t: (key: string) => key }),
}));

const getGraph = vi.mocked(superCodingApi.getGraph);
const listProcesses = vi.mocked(agentRuntimeApi.listSessionProcesses);
const stopProcess = vi.mocked(agentRuntimeApi.stopSessionProcess);
const getSubagents = vi.mocked(agentRuntimeApi.getSessionEnvironmentSubagents);

function process(overrides: Partial<SessionBackgroundProcess> = {}): SessionBackgroundProcess {
  return {
    id: "term_bg",
    command: "npm run dev -- --port 5173",
    pid: 991,
    state: "active",
    exitCode: null,
    startedAt: "2026-11-19T00:00:00.000Z",
    endedAt: null,
    terminalId: "term_bg",
    projectId: "p1",
    kind: "service",
    ports: [5173],
    ...overrides,
  };
}

beforeEach(() => {
  getGraph.mockReset();
  getGraph.mockResolvedValue({ graph: null, runs: [] });
  listProcesses.mockReset();
  stopProcess.mockReset();
  getSubagents.mockImplementation(async (sessionId) => ({
    sessionId,
    subagents: [],
    refreshedAt: "",
  }));
  useSessionWorkspaceStore.setState({ sessions: {} });
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T00:01:05.000Z"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("lists a running background service with its type, duration and stop action", async () => {
  listProcesses.mockResolvedValue({ items: [process()] });
  stopProcess.mockResolvedValue({
    items: [
      process({
        state: "closed",
        exitCode: 0,
        endedAt: "2026-11-19T00:01:05.000Z",
      }),
    ],
  });

  render(<SuperWorkflowBoard sessionId="s1" />);

  expect(await screen.findByText("npm run dev -- --port 5173")).toBeTruthy();
  expect(screen.getByText("进程")).toBeTruthy();
  expect(screen.getByText("运行中")).toBeTruthy();
  
  
  expect(
    document.querySelector('time[datetime="2026-11-19T00:00:00.000Z"]'),
  ).toBeTruthy();
  expect(screen.getByText(/:5173/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "停止" }));
  expect(stopProcess).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认停止" }));
  await waitFor(() => expect(stopProcess).toHaveBeenCalledWith("s1", "term_bg"));
  
  await waitFor(() => expect(screen.queryByText("运行中")).toBeNull());
});

it("lists a finished service in the same list and shows its exit code", async () => {
  listProcesses.mockResolvedValue({
    items: [
      process({
        state: "closed",
        exitCode: 0,
        endedAt: "2026-11-19T00:00:30.000Z",
      }),
    ],
  });

  render(<SuperWorkflowBoard sessionId="s1" />);

  expect(await screen.findByRole("heading", { name: "后台任务" })).toBeTruthy();
  expect(await screen.findByText("npm run dev -- --port 5173")).toBeTruthy();
  expect(screen.getByText("退出码 0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
  
  expect(screen.queryByText("已结束")).toBeNull();
  expect(screen.queryByRole("button", { name: /条已结束|收起/ })).toBeNull();
});

it("shows the empty state only when neither workflows nor processes exist", async () => {
  listProcesses.mockResolvedValue({ items: [] });
  render(<SuperWorkflowBoard sessionId="s1" />);
  expect(await screen.findByText("还没有后台任务")).toBeTruthy();
  expect(screen.queryByText("没有进行中的后台任务")).toBeNull();
});


function CountsProbe({ sessionId }: { sessionId: string }) {
  const counts = useBackgroundTaskCounts(sessionId);
  return <output data-testid="counts">{`${counts.live}/${counts.total}`}</output>;
}

it("counts a running process as live and a finished one as board content", async () => {
  listProcesses.mockResolvedValue({ items: [process()] });
  const running = render(<CountsProbe sessionId="s1" />);
  
  await waitFor(() => expect(screen.getByTestId("counts").textContent).toBe("1/1"));
  running.unmount();

  listProcesses.mockResolvedValue({
    items: [
      process({
        id: "term_done",
        state: "closed",
        exitCode: 0,
        endedAt: "2026-11-19T00:01:05.000Z",
      }),
    ],
  });
  render(<CountsProbe sessionId="s2" />);
  
  await waitFor(() => expect(screen.getByTestId("counts").textContent).toBe("0/1"));
});

it("lists and counts an independent task alongside its workflow without counting executors", async () => {
  const sessionId = "s-delegated";
  const task: SessionEnvironmentSubagent = {
    id: "independent",
    parentSessionId: sessionId,
    subagentName: "Scout",
    profileId: "subagent",
    title: "梳理入口",
    prompt: "查找入口",
    status: "running",
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:00:00.000Z",
    completedAt: null,
    resultSummary: null,
  };
  const run = {
    id: "workflow",
    sessionId,
    title: "验证工作流",
    rev: 1,
    phase: "running",
    maxConcurrent: 1,
    maxNodes: 1,
    edges: [],
    nodes: [{ id: "verify", status: "running", title: "验证", childSessionId: "worker" }],
    verifyNodeId: null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  } as SuperGraph;
  getGraph.mockResolvedValue({ graph: run, runs: [run] });
  listProcesses.mockResolvedValue({ items: [process({ kind: "terminal" })] });
  getSubagents.mockResolvedValue({
    sessionId,
    refreshedAt: "",
    subagents: [task, { ...task, id: "worker", title: "执行会话" }],
  });

  render(<><SuperWorkflowBoard sessionId={sessionId} /><CountsProbe sessionId={sessionId} /></>);

  const taskButton = await screen.findByRole("button", { name: /梳理入口/ });
  await waitFor(() => expect(screen.getByTestId("counts")).toHaveTextContent("2/2"));
  expect(screen.getByText("验证工作流")).toBeVisible();
  expect(taskButton).not.toHaveTextContent("Scout");
  expect(screen.queryByText("执行会话")).toBeNull();
  expect(screen.queryByText("npm run dev -- --port 5173")).toBeNull();
  fireEvent.click(taskButton);
  expect(useSessionWorkspaceStore.getState().sessions[sessionId]?.subagent)
    .toMatchObject({ sessionId: task.id, title: task.title });
});
