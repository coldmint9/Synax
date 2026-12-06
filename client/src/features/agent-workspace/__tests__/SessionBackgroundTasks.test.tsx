import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { SuperGraph } from "../../../../../packages/contracts/super-coding";
import { SessionBackgroundTasks } from "../SessionBackgroundTasks";
import {
  agentRuntimeApi,
  type SessionBackgroundProcess,
  type SessionEnvironmentSubagent,
} from "../../../adapters/transport/agentRuntime";
import {
  terminalApi,
  type TerminalSession,
} from "../../../adapters/transport/terminal";
import { useTerminalStore } from "../../terminal/terminalStore";
import { useRightPanelHomeStore } from "../state/rightPanelHomeStore";
import { useSessionWorkspaceStore } from "../state/sessionWorkspaceStore";
import { useNotificationStore } from "../../../shared/state/notificationStore";
import type { WorkspaceEnvironmentView } from "../workspaceEnvironmentView";
import type { TerminalUseListItem } from "../../../adapters/transport/terminalUse";

const superState = vi.hoisted(() => ({
  graph: null as SuperGraph | null,
  runs: [] as SuperGraph[],
  loading: false,
  error: null as string | null,
  refresh: async () => {},
  sendCommand: async () => ({ ok: true as const }),
}));

vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listSessionProcesses: vi.fn(),
    stopSessionProcess: vi.fn(),
    updateTaskWatch: vi.fn(),
    deleteSessionProcess: vi.fn(),
    getSessionEnvironmentSubagents: vi.fn(),
  },
}));
vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: () => () => {},
}));
vi.mock("../../../adapters/transport/terminal", () => ({
  terminalApi: {
    get: vi.fn(),
    create: vi.fn(),
    stop: vi.fn(),
    remove: vi.fn(),
    list: vi.fn(),
  },
}));
vi.mock("../super-coding/useSuperGraph", () => ({
  useSuperGraph: () => superState,
}));
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "en",
    t: (key: string) => key,
  }),
}));


const terminalUse = vi.hoisted(() => ({
  sessions: [] as TerminalUseListItem[],
}));

vi.mock("../../terminal-use/useTerminalUse", () => ({
  useTerminalProjectSessions: () => terminalUse.sessions,
  useTerminalSession: () => ({ view: null, lines: [], error: null }),
}));

const process: SessionBackgroundProcess = {
  id: "job",
  command: "npm run dev",
  pid: 42,
  state: "active",
  exitCode: null,
  startedAt: "2026-09-16T00:00:00.000Z",
  endedAt: null,
};

const run = {
  id: "run-1",
  sessionId: "one",
  title: "Ship the toolbar polish",
  rev: 1,
  phase: "running",
  maxNodes: 3,
  maxConcurrent: 2,
  nodes: [],
  edges: [],
  verifyNodeId: null,
  createdAt: "2026-09-16T00:00:00.000Z",
  updatedAt: "2026-09-16T00:01:00.000Z",
} as unknown as SuperGraph;

const child: SessionEnvironmentSubagent = {
  id: "child-1",
  parentSessionId: "one",
  subagentName: "Scout",
  profileId: "explorer",
  status: "running",
  title: null,
  prompt: "Map the failing toolbar tests",
  createdAt: "2026-09-16T00:00:00.000Z",
  updatedAt: "2026-09-16T00:01:00.000Z",
  completedAt: null,
  resultSummary: null,
};

function environmentWith(
  subagents: SessionEnvironmentSubagent[],
): WorkspaceEnvironmentView {
  return {
    sessionId: "one",
    projectId: "p",
    rootId: "r",
    name: "repo",
    status: "ready",
    workspacePath: "/work/app",
    branch: "main",
    headCommitSha: "",
    dirty: false,
    additions: 0,
    deletions: 0,
    changedFiles: [],
    agentChangedFiles: [],
    outputFiles: [],
    repositories: [],
    subagents,
    refreshedAt: "2026-09-16T00:00:00.000Z",
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
  terminalUse.sessions = [];
  superState.graph = null;
  superState.runs = [];
  superState.error = null;
  useRightPanelHomeStore.setState({
    tab: "widgets",
    focusRunId: null,
    expandToken: 0,
  });
  useSessionWorkspaceStore.setState({ sessions: {} });
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [process],
  });
  vi.mocked(agentRuntimeApi.getSessionEnvironmentSubagents).mockImplementation(
    async (sessionId) => ({ sessionId, subagents: [], refreshedAt: "" }),
  );
});

it("pushes a stopped service terminal's ended state into the terminal drawer", async () => {
  const service = {
    ...process,
    id: "svc",
    terminalId: "term-1",
    kind: "service" as const,
    projectId: "p",
  };
  const terminal = (state: string): TerminalSession => ({
    id: "term-1",
    projectId: "p",
    rootId: "r",
    ownerSessionId: "one",
    kind: "service",
    title: "npm run dev",
    cwd: "/p",
    shell: "/bin/sh",
    command: "npm run dev",
    pid: 42,
    state,
    exitCode: null,
    startedAt: "",
    endedAt: null,
    cols: 80,
    rows: 24,
  });
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [service],
  });
  vi.mocked(agentRuntimeApi.stopSessionProcess).mockResolvedValue({
    items: [{ ...service, state: "closed" }],
  });
  vi.mocked(terminalApi.get).mockResolvedValue(terminal("closed"));
  useTerminalStore.setState({
    open: true,
    tabs: [],
    activeId: null,
    pending: 0,
    error: null,
  });
  useTerminalStore.getState().accept(terminal("active"));
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Stop npm run dev" }),
  );
  await waitFor(() =>
    expect(useTerminalStore.getState().tabs[0]?.terminal.state).toBe("closed"),
  );
  expect(terminalApi.get).toHaveBeenCalledWith("p", "term-1");
});

it("shows task titles instead of the raw command", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [
      {
        ...process,
        taskTitle: "Dev server",
        command: "cd /work/app && npm run dev",
      },
    ],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  expect(await screen.findByText("Dev server")).toBeInTheDocument();
  expect(
    screen.queryByText("cd /work/app && npm run dev"),
  ).not.toBeInTheDocument();
  
  expect(
    screen.getByRole("button", { name: "Stop cd /work/app && npm run dev" }),
  ).toBeInTheDocument();
});

it("counts the running time of a live background command", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [
      {
        ...process,
        startedAt: new Date(Date.now() - 5_000).toISOString(),
      },
    ],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  const stop = await screen.findByRole("button", {
    name: "Stop npm run dev",
  });
  const clock = stop.closest(".bui-process-row")?.querySelector(
    ".bui-process-clock",
  );
  expect(clock?.textContent).toMatch(/^\d+s$/);
});

it("lists a Super Mode run and opens the background task panel on click", async () => {
  superState.runs = [run];
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.click(
    await screen.findByRole("button", { name: /Ship the toolbar polish/ }),
  );
  expect(useRightPanelHomeStore.getState().tab).toBe("workflows");
  expect(useRightPanelHomeStore.getState().focusRunId).toBe("run-1");
});

it("lists a standalone task and opens its execution details by task title", async () => {
  render(
    <SessionBackgroundTasks
      sessionId="one"
      environment={environmentWith([child])}
    />,
  );
  const task = await screen.findByRole("button", { name: /Map the failing toolbar tests/ });
  expect(task).not.toHaveTextContent("Scout");
  await userEvent.click(task);
  expect(
    useSessionWorkspaceStore.getState().sessions["one"]?.subagent,
  ).toMatchObject({ sessionId: "child-1", title: "Map the failing toolbar tests" });
});

it("shows one background task when a workflow and its executor are both present", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({ items: [] });
  superState.runs = [{
    ...run,
    nodes: [
      { id: "verify", status: "completed", childSessionId: child.id } as SuperGraph["nodes"][number],
    ],
  }];
  render(
    <SessionBackgroundTasks
      sessionId="one"
      environment={environmentWith([{ ...child, status: "completed" }])}
    />,
  );

  expect(await screen.findByRole("button", { name: "Background tasks 1" })).toBeVisible();
  expect(screen.queryByText("Map the failing toolbar tests")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /Ship the toolbar polish/ }));
  expect(useRightPanelHomeStore.getState().focusRunId).toBe(run.id);
});
it("shows the delete confirmation when hovering a service's trash button", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [{ ...process, id: "svc", kind: "service" }],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.hover(
    await screen.findByRole("button", { name: "Delete record npm run dev" }),
  );
  expect(await screen.findByText("Stop and delete?")).toBeVisible();
});

it("clears finished records only and leaves a running task alone", async () => {
  const finished = {
    ...process,
    id: "svc-1",
    terminalId: "svc-1",
    state: "closed",
    exitCode: 0,
    endedAt: "2026-09-16T00:05:00.000Z",
    kind: "service" as const,
    projectId: "p",
  };
  const running = {
    ...process,
    id: "svc-2",
    command: "npm run build",
    kind: "service" as const,
    projectId: "p",
  };
  vi.mocked(agentRuntimeApi.listSessionProcesses)
    .mockResolvedValueOnce({ items: [finished, running] })
    .mockResolvedValue({ items: [running] });
  vi.mocked(agentRuntimeApi.deleteSessionProcess).mockResolvedValue({
    items: [],
  });
  useTerminalStore.setState({
    open: true,
    tabs: [],
    activeId: null,
    pending: 0,
    error: null,
  });
  useTerminalStore.getState().accept({
    id: "svc-1",
    projectId: "p",
    rootId: "r",
    ownerSessionId: "one",
    kind: "service",
    title: "npm run dev",
    cwd: "/p",
    shell: "/bin/sh",
    command: "npm run dev",
    pid: 42,
    state: "closed",
    exitCode: 0,
    startedAt: "",
    endedAt: null,
    cols: 80,
    rows: 24,
  } satisfies TerminalSession);
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Clear finished background tasks",
    }),
  );
  await waitFor(() =>
    expect(
      agentRuntimeApi.deleteSessionProcess,
    ).toHaveBeenCalledExactlyOnceWith("one", "svc-1"),
  );
  
  expect(agentRuntimeApi.stopSessionProcess).not.toHaveBeenCalled();
  expect(agentRuntimeApi.deleteSessionProcess).not.toHaveBeenCalledWith(
    "one",
    "svc-2",
  );
  expect(screen.getByText("npm run build")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Stop npm run build" }),
  ).toBeInTheDocument();
  await waitFor(() => expect(useTerminalStore.getState().tabs).toHaveLength(0));
});

it("hides the clear action while every background record still runs", async () => {
  render(<SessionBackgroundTasks sessionId="one" />);
  expect(
    await screen.findByRole("button", { name: /Background tasks/ }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Clear finished background tasks" }),
  ).toBeNull();
});

it("reports a failed clear as a global notification instead of inside the card", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [
      {
        ...process,
        id: "svc-9",
        state: "closed",
        exitCode: 0,
        endedAt: "2026-09-16T00:05:00.000Z",
        kind: "service" as const,
        projectId: "p",
      },
    ],
  });
  vi.mocked(agentRuntimeApi.deleteSessionProcess).mockRejectedValue(
    new Error("Clear failed"),
  );
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Clear finished background tasks",
    }),
  );
  await waitFor(() =>
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      type: "error",
      message: "Clear failed",
    }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("reports a failed process read as a notification instead of inside the card", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockRejectedValue(
    new Error("List read failed"),
  );
  render(<SessionBackgroundTasks sessionId="one" />);
  await waitFor(() =>
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      type: "error",
      message: "List read failed",
    }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

it("lists the owned service and allows retrying a failed stop without double submission", async () => {
  let reject: (error: Error) => void = () => {};
  vi.mocked(agentRuntimeApi.stopSessionProcess)
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValue({ items: [{ ...process, state: "closed" }] });
  render(<SessionBackgroundTasks sessionId="one" />);
  const button = await screen.findByRole("button", {
    name: "Stop npm run dev",
  });
  expect(screen.getByText("PID 42")).toBeInTheDocument();
  await userEvent.dblClick(button);
  expect(agentRuntimeApi.stopSessionProcess).toHaveBeenCalledTimes(1);
  expect(button).toBeDisabled();
  await act(async () => reject(new Error("Could not confirm termination")));
  expect(useNotificationStore.getState().notifications[0]).toMatchObject({
    type: "error",
    message: "Could not confirm termination",
  });
  
  expect(screen.queryByRole("alert")).toBeNull();
  await userEvent.click(button);
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Stop npm run dev" }),
    ).not.toBeInTheDocument(),
  );
  expect(agentRuntimeApi.stopSessionProcess).toHaveBeenLastCalledWith(
    "one",
    "job",
  );
});

it("ignores process lists belonging to the session that was left", async () => {
  let resolveOld: (value: any) => void = () => {};
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockImplementation((id) =>
    id === "one"
      ? new Promise((resolve) => {
          resolveOld = resolve;
        })
      : Promise.resolve({ items: [] }),
  );
  const view = render(<SessionBackgroundTasks sessionId="one" />);
  view.rerender(<SessionBackgroundTasks sessionId="two" />);
  await act(async () => resolveOld({ items: [process] }));
  expect(screen.queryByText("npm run dev")).not.toBeInTheDocument();
});

it("keeps the panel when the conversation's only terminals are terminal-use sessions", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({ items: [] });
  terminalUse.sessions = [
    {
      sessionId: "tu_1",
      terminalId: "term-1",
      ownerSessionId: "one",
      title: "ops@web-01",
      transport: "ssh",
      state: "active",
      leaseOwner: "none",
      idleMs: 0,
    },
  ];
  render(<SessionBackgroundTasks sessionId="one" projectId="p" />);
  expect(
    await screen.findByRole("button", { name: /Background tasks/ }),
  ).toBeInTheDocument();
});

it("hides the empty card until a background task exists", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [],
  });
  const view = render(<SessionBackgroundTasks sessionId="empty" />);
  await waitFor(() =>
    expect(agentRuntimeApi.listSessionProcesses).toHaveBeenCalledWith("empty"),
  );
  expect(
    screen.queryByRole("button", { name: /Background tasks/ }),
  ).not.toBeInTheDocument();
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [{ ...process, kind: "service" }],
  });
  view.rerender(<SessionBackgroundTasks sessionId="empty-next" />);
  const header = await screen.findByRole("button", {
    name: /Background tasks/,
  });
  expect(header).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(header);
  expect(header).toHaveAttribute("aria-expanded", "false");
});

it("lists finished tasks in the section instead of a nested group", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [
      {
        ...process,
        state: "closed",
        exitCode: 0,
        endedAt: "2026-09-16T00:05:00.000Z",
      },
    ],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  expect(await screen.findByText("npm run dev")).toBeInTheDocument();
  
  
  
  expect(
    screen.queryByRole("button", { name: /^(finished|已结束)/i }),
  ).not.toBeInTheDocument();
});

it("deletes closed history directly", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [
      {
        ...process,
        state: "closed",
        endedAt: "2026-09-16T00:05:00.000Z",
      },
    ],
  });
  vi.mocked(agentRuntimeApi.deleteSessionProcess).mockResolvedValue({
    items: [],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Delete record npm run dev" }),
  );
  await waitFor(() =>
    expect(screen.queryByText("npm run dev")).not.toBeInTheDocument(),
  );
  expect(agentRuntimeApi.deleteSessionProcess).toHaveBeenCalledWith(
    "one",
    "job",
  );
  expect(agentRuntimeApi.stopSessionProcess).not.toHaveBeenCalled();
});

it("allows cancelling or dismissing the running service confirmation without stopping", async () => {
  const user = userEvent.setup();
  render(<SessionBackgroundTasks sessionId="one" />);
  const button = await screen.findByRole("button", {
    name: "Delete record npm run dev",
  });
  expect(button).toBeEnabled();
  await user.hover(button);
  expect(
    await screen.findByRole("dialog", { name: "Stop and delete?" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await user.hover(button);
  await screen.findByRole("dialog");
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  expect(agentRuntimeApi.stopSessionProcess).not.toHaveBeenCalled();
  expect(agentRuntimeApi.deleteSessionProcess).not.toHaveBeenCalled();
});

it("waits for stopping to succeed before deleting and prevents duplicate submission", async () => {
  let finishStop!: (value: any) => void;
  vi.mocked(agentRuntimeApi.stopSessionProcess).mockImplementation(
    () =>
      new Promise((resolve) => {
        finishStop = resolve;
      }),
  );
  vi.mocked(agentRuntimeApi.deleteSessionProcess).mockResolvedValue({
    items: [],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.hover(
    await screen.findByRole("button", { name: "Delete record npm run dev" }),
  );
  expect(agentRuntimeApi.stopSessionProcess).not.toHaveBeenCalled();
  await userEvent.dblClick(
    await screen.findByRole("button", { name: "Stop and delete" }),
  );
  expect(agentRuntimeApi.stopSessionProcess).toHaveBeenCalledExactlyOnceWith(
    "one",
    "job",
  );
  expect(agentRuntimeApi.deleteSessionProcess).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Delete record npm run dev" }),
  ).toBeDisabled();
  await act(async () =>
    finishStop({
      items: [
        {
          ...process,
          state: "closed",
          endedAt: "2026-09-16T00:05:00.000Z",
        },
      ],
    }),
  );
  await waitFor(() =>
    expect(screen.queryByText("npm run dev")).not.toBeInTheDocument(),
  );
  expect(agentRuntimeApi.deleteSessionProcess).toHaveBeenCalledExactlyOnceWith(
    "one",
    "job",
  );
});

it("keeps the record when stopping fails", async () => {
  vi.mocked(agentRuntimeApi.stopSessionProcess).mockRejectedValue(
    new Error("Could not stop service"),
  );
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.hover(
    await screen.findByRole("button", { name: "Delete record npm run dev" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Stop and delete" }),
  );
  await waitFor(() =>
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      type: "error",
      message: "Could not stop service",
    }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("npm run dev")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Delete record npm run dev" }),
  ).toBeEnabled();
  expect(agentRuntimeApi.deleteSessionProcess).not.toHaveBeenCalled();
});

it("keeps stopped history available to retry when deletion fails", async () => {
  vi.mocked(agentRuntimeApi.stopSessionProcess).mockResolvedValue({
    items: [
      {
        ...process,
        state: "closed",
        endedAt: "2026-09-16T00:05:00.000Z",
      },
    ],
  });
  vi.mocked(agentRuntimeApi.deleteSessionProcess)
    .mockRejectedValueOnce(new Error("Delete failed"))
    .mockResolvedValue({ items: [] });
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.hover(
    await screen.findByRole("button", { name: "Delete record npm run dev" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Stop and delete" }),
  );
  await waitFor(() =>
    expect(useNotificationStore.getState().notifications[0]).toMatchObject({
      type: "error",
      message: "Delete failed",
    }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Stop npm run dev" }),
  ).not.toBeInTheDocument();
  await userEvent.click(
    screen.getByRole("button", { name: "Delete record npm run dev" }),
  );
  await waitFor(() =>
    expect(screen.queryByText("npm run dev")).not.toBeInTheDocument(),
  );
  expect(agentRuntimeApi.stopSessionProcess).toHaveBeenCalledTimes(1);
});

it("does not render manually created terminals", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [{ ...process, command: "zsh", kind: "terminal" }],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  await waitFor(() =>
    expect(agentRuntimeApi.listSessionProcesses).toHaveBeenCalledWith("one"),
  );
  expect(screen.queryByText("zsh")).not.toBeInTheDocument();
});

it("highlights running services that expose a mapped port in green", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [{ ...process, command: "vite --port 5173", ports: [5173] }],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  const stop = await screen.findByRole("button", {
    name: "Stop vite --port 5173",
  });
  expect(stop.closest(".bui-process-row")).toHaveClass(
    "bui-process-row--ports",
  );
  expect(screen.getByText(":5173")).toBeInTheDocument();
  
  expect(
    document.querySelector(".bui-process-meta .bui-status"),
  ).not.toBeInTheDocument();
});

it("does not highlight services without mapped ports", async () => {
  render(<SessionBackgroundTasks sessionId="one" />);
  const stop = await screen.findByRole("button", { name: "Stop npm run dev" });
  expect(stop.closest(".bui-process-row")).not.toHaveClass(
    "bui-process-row--ports",
  );
  expect(
    document.querySelector(".bui-process-meta .bui-status"),
  ).not.toBeInTheDocument();
});


const asyncCommand: SessionBackgroundProcess = {
  id: "cmd_1",
  command: "sleep 30",
  taskTitle: "sleep 30",
  pid: null,
  state: "running",
  exitCode: null,
  startedAt: new Date(Date.now() - 5_000).toISOString(),
  endedAt: null,
  kind: "command",
};

it("lists an async command task as a card with its command and running time", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [asyncCommand],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  const row = (await screen.findByText("sleep 30")).closest(".bui-process-row");
  expect(row).toHaveAttribute("data-kind", "command");
  expect(row?.querySelector(".bui-process-clock")?.textContent).toMatch(/^\d+s$/);
  expect(await screen.findByRole("button", { name: "Background tasks 1" })).toBeVisible();
});

it("stops an async command task through the runtime like any other row", async () => {
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({
    items: [asyncCommand],
  });
  vi.mocked(agentRuntimeApi.stopSessionProcess).mockResolvedValue({
    items: [{ ...asyncCommand, state: "closed", exitCode: null, endedAt: new Date().toISOString() }],
  });
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "Stop sleep 30" }),
  );
  expect(agentRuntimeApi.stopSessionProcess).toHaveBeenCalledWith("one", "cmd_1");
  
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Stop sleep 30" })).toBeNull(),
  );
});

it("pauses and cancels a watch without stopping its background process", async () => {
  const watching = { ...process, watch: { runId: "owner", paused: false } };
  vi.mocked(agentRuntimeApi.listSessionProcesses).mockResolvedValue({ items: [watching] });
  vi.mocked(agentRuntimeApi.updateTaskWatch)
    .mockResolvedValueOnce({ items: [{ ...watching, watch: { runId: "owner", paused: true } }] })
    .mockResolvedValueOnce({ items: [process] });
  render(<SessionBackgroundTasks sessionId="one" />);
  await userEvent.click(await screen.findByRole("button", { name: "Pause watch" }));
  expect(await screen.findByRole("button", { name: "Resume watch" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Cancel watch" }));
  expect(agentRuntimeApi.updateTaskWatch).toHaveBeenNthCalledWith(1, "one", "owner", "pause");
  expect(agentRuntimeApi.updateTaskWatch).toHaveBeenNthCalledWith(2, "one", "owner", "cancel");
  expect(screen.queryByRole("button", { name: "Cancel watch" })).toBeNull();
  expect(agentRuntimeApi.stopSessionProcess).not.toHaveBeenCalled();
});
