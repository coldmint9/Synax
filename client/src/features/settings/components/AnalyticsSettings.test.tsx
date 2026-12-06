import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  agentRuntimeApi,
  type GlobalAnalytics,
  type ProjectAnalytics,
  type SessionStats,
} from "../../../adapters/transport/agentRuntime";
import {
  useShellStore,
  type ProjectSummary,
} from "../../../shared/state/shellStore";
import { AnalyticsSettings } from "./AnalyticsSettings";

const now = "2026-10-22T10:00:00.000Z";

const projectIds = { synax: "project-1", billing: "project-2" };

const totalsFor = (
  sessions: number,
  tokens: { input: number; output: number },
): ProjectAnalytics["totals"] => ({
  sessions,
  activeSessions: sessions,
  archivedSessions: 0,
  deletedSessions: 0,
  steps: sessions * 5,
  completedRuns: sessions,
  toolCalls: sessions * 7,
  userInputs: sessions,
  durationMs: sessions * 120_000,
  tokens: { ...tokens, total: tokens.input + tokens.output },
  cache: {
    inputTokens: tokens.input,
    cacheReadTokens: 4_000,
    ratio: 0.4,
    recorded: sessions,
    requests: sessions,
  },
  context: {
    totalTokens: sessions * 10_000,
    windowTokens: 100_000,
    percent: 30,
    measuredSessions: sessions,
  },
  composition: {
    messages: 15_000,
    tools: 9_000,
    mcp: 2_000,
    skills: 2_000,
    system: 2_000,
    total: 30_000,
  },
});

const sessionRow = (
  id: string,
  projectId: string,
  title: string,
  steps: number,
): ProjectAnalytics["sessions"][number] => ({
  id,
  projectId,
  parentSessionId: null,
  sessionGroup: "功能需求",
  title,
  status: "completed",
  createdAt: now,
  completedAt: now,
  durationMs: steps * 60_000,
  userInputCount: 1,
  updatedAt: now,
  model: "deepseek-v4-flash",
  context: {
    total: 10_000,
    limit: 100_000,
    percent: 10,
    measuredAt: now,
    composition: {
      version: 2,
      messages: 5_000,
      tools: 2_000,
      mcp: 1_000,
      skills: 1_000,
      system: 1_000,
      total: 10_000,
      measuredAt: now,
    },
  },
  analytics: {
    version: 1,
    updatedAt: now,
    steps,
    completedRuns: 1,
    completedRunSteps: steps,
    toolCalls: steps,
    toolCounts: { read_file: steps },
    usage: {
      input: 10_000,
      output: 2_000,
      reasoning: 0,
      cacheRead: 4_000,
      cacheWrite: 0,
      total: 12_000,
      requests: 1,
      recorded: 1,
      missing: 0,
    },
    models: {
      "deepseek-v4-flash": {
        steps,
        input: 10_000,
        output: 2_000,
        total: 12_000,
      },
    },
    durationMs: steps * 60_000,
    userInputCount: 1,
    lastUserInputId: "input-1",
    lastStepId: `step-${steps}`,
    lastCompletedRunId: "run-1",
  },
});

const modelUsage = (total: number) => [
  {
    model: "deepseek-v4-flash",
    sessions: 1,
    steps: 5,
    input: 10_000,
    output: 2_000,
    total,
  },
];

const groupRow = (sessions: number): ProjectAnalytics["groups"][number] => ({
  sessionGroup: "功能需求",
  sessions,
  activeSessions: 0,
  steps: sessions * 5,
  completedRuns: sessions,
  toolCalls: sessions * 7,
  userInputs: sessions,
  durationMs: sessions * 120_000,
  tokens: { input: 10_000, output: 2_000, total: 12_000 },
});

const globalAnalytics: GlobalAnalytics = {
  generatedAt: now,
  pendingBackfill: 0,
  totals: totalsFor(3, { input: 30_000, output: 6_000 }),
  models: modelUsage(36_000),
  tools: [{ toolId: "read_file", calls: 21 }],
  groups: [groupRow(3)],
  sessions: [
    sessionRow("session-1", projectIds.synax, "Investigate composer", 5),
    sessionRow("session-2", projectIds.synax, "Legacy session", 1),
    sessionRow("session-3", projectIds.billing, "Reconcile invoices", 2),
  ],
  workspaces: [
    {
      projectId: projectIds.synax,
      totals: totalsFor(2, { input: 20_000, output: 4_000 }),
      models: modelUsage(24_000),
      tools: [{ toolId: "read_file", calls: 14 }],
      groups: [groupRow(2)],
    },
    {
      projectId: projectIds.billing,
      totals: totalsFor(1, { input: 10_000, output: 2_000 }),
      models: modelUsage(12_000),
      tools: [{ toolId: "read_file", calls: 7 }],
      groups: [groupRow(1)],
    },
  ],
};

const stats = {
  roundCount: 5,
  averageStepsPerCompletedRun: 2.5,
  toolCallCount: 7,
  usage: {
    self: { input: 10_000, output: 2_000, cacheRead: 4_000 },
  },
} as unknown as SessionStats;

const usage = {
  totalCalls: 7,
  items: [
    {
      kind: "tool" as const,
      id: "read_file",
      label: "Read file",
      callCount: 7,
      lastCalledAt: now,
    },
  ],
};

const projects = [
  { id: projectIds.synax, name: "Synax" },
  { id: projectIds.billing, name: "计费平台" },
] as unknown as ProjectSummary[];


const workspaceCard = (name: string) =>
  within(screen.getByRole("region", { name: "按工作区分组" })).getByRole(
    "button",
    { name: new RegExp(name) },
  );

describe("AnalyticsSettings", () => {
  beforeEach(() => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, locale: "zh" },
      projects,
    }));
    vi.spyOn(agentRuntimeApi, "getGlobalAnalytics").mockResolvedValue(
      globalAnalytics,
    );
    vi.spyOn(agentRuntimeApi, "getSessionStats").mockResolvedValue(stats);
    vi.spyOn(agentRuntimeApi, "getSessionInvocationUsage").mockResolvedValue(
      usage,
    );
  });

  it("renders the global totals with every workspace grouped in one page", async () => {
    render(<AnalyticsSettings />);
    expect(
      await screen.findByRole("heading", { name: "数据统计" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("上下文构成")).toBeInTheDocument();
    expect(workspaceCard("全部工作区")).toHaveAttribute("aria-pressed", "true");
    expect(workspaceCard("Synax")).toBeInTheDocument();
    expect(workspaceCard("计费平台")).toBeInTheDocument();
    expect(screen.getByText("Investigate composer")).toBeInTheDocument();
    expect(screen.getByText("Legacy session")).toBeInTheDocument();
    expect(screen.getByText("Reconcile invoices")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "工作区" })).toBeInTheDocument();
    expect(screen.getAllByText("30.0%").length).toBeGreaterThan(0);
    
    expect(agentRuntimeApi.getGlobalAnalytics).toHaveBeenCalledWith();
  });

  it("keeps refreshing after an unchanged backfill count and stops at completion", async () => {
    vi.useFakeTimers();
    const get = vi.mocked(agentRuntimeApi.getGlobalAnalytics);
    get.mockClear();
    const pending = { ...globalAnalytics, pendingBackfill: 1 };
    get.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending).mockResolvedValueOnce(globalAnalytics);
    const view = render(<AnalyticsSettings />);
    try {
      await act(async () => {});
      expect(screen.getByText(/正在为 1 个历史会话/)).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(get).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(get).toHaveBeenCalledTimes(3);
      expect(screen.queryByText(/正在为 1 个历史会话/)).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(get).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("distinguishes same-name Flow epochs and shows only measured cache hits", async () => {
    const used = sessionRow("flow-2", projectIds.synax, "同名 Bot", 9);
    used.flowEpoch = 2;
    used.analytics!.usage = {
      ...used.analytics!.usage,
      requests: 9,
      recorded: 9,
      matchedCache: { input: 0, read: 0, requests: 0 },
    };
    const idle = {
      ...sessionRow("flow-1", projectIds.synax, "同名 Bot", 0),
      status: "idle" as const,
      flowEpoch: 1,
      model: null,
      analytics: null,
    };
    vi.mocked(agentRuntimeApi.getGlobalAnalytics).mockResolvedValue({
      ...globalAnalytics,
      sessions: [used, idle],
    });
    render(<AnalyticsSettings />);

    expect(await screen.findByText("第 1 段 · 无模型")).toBeInTheDocument();
    expect(screen.getByText("空闲")).toBeInTheDocument();
    expect(screen.getByText("第 2 段 · deepseek-v4-flash")).toBeInTheDocument();
    expect(screen.getByText("— · 0/9")).toBeInTheDocument();
  });

  it("narrows the panels and the session list to a picked workspace", async () => {
    const user = userEvent.setup();
    render(<AnalyticsSettings />);
    await screen.findByText("Investigate composer");

    await user.click(workspaceCard("计费平台"));

    expect(screen.queryByText("Investigate composer")).not.toBeInTheDocument();
    expect(screen.queryByText("Legacy session")).not.toBeInTheDocument();
    expect(screen.getByText("Reconcile invoices")).toBeInTheDocument();
    expect(workspaceCard("计费平台")).toHaveAttribute("aria-pressed", "true");

    await user.click(workspaceCard("全部工作区"));

    expect(await screen.findByText("Investigate composer")).toBeInTheDocument();
    expect(screen.getByText("Reconcile invoices")).toBeInTheDocument();
  });

  it("loads the original per-session statistics on demand", async () => {
    const user = userEvent.setup();
    render(<AnalyticsSettings />);
    await screen.findByText("Investigate composer");
    await user.click(screen.getByText("Investigate composer"));
    await waitFor(() =>
      expect(agentRuntimeApi.getSessionStats).toHaveBeenCalledWith("session-1"),
    );
    expect(await screen.findByText("运行概况")).toBeInTheDocument();
    expect(screen.getByText("调用分布")).toBeInTheDocument();
    expect(screen.getByText("Read file")).toBeInTheDocument();
  });

  it("names the archived and deleted partitions of the session total", async () => {
    vi.spyOn(agentRuntimeApi, "getGlobalAnalytics").mockResolvedValue({
      ...globalAnalytics,
      totals: {
        ...globalAnalytics.totals,
        sessions: 5,
        activeSessions: 2,
        archivedSessions: 2,
        deletedSessions: 1,
      },
    });
    render(<AnalyticsSettings />);
    expect(
      await screen.findByText("2 进行中 · 2 已归档 · 1 已删除"),
    ).toBeInTheDocument();
  });

  it("falls back to the live count when an older server omits the partitions", async () => {
    render(<AnalyticsSettings />);
    expect(await screen.findByText("3 进行中")).toBeInTheDocument();
  });
});
