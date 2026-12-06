import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentRun,
  AgentSession,
} from "../../../../adapters/transport/agentRuntime";
import type { CloseoutReport } from "../../../../../../packages/contracts/closeout";
import { SessionCloseoutCard } from "../SessionCloseoutCard";

const locale = vi.hoisted(() => ({ value: "zh" }));
const startCloseoutStep = vi.hoisted(() =>
  vi.fn(async () => undefined as void),
);

vi.mock("../../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: locale.value, t: (key: string) => key }),
}));
vi.mock("../closeoutActions", () => ({
  startCloseoutStep,
}));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => () => {},
}));

function makeReport(runId: string): CloseoutReport {
  return {
    runId,
    recap: "MR !653 已创建，master 还有一个存量编译问题。",
    ask: "要我顺手修掉 master 上的编译问题吗？",
    steps: [
      {
        id: "s1",
        kind: "new_session",
        label: "顺手修复",
        title: "修复 master 存量编译问题",
        prompt: "修复它。",
        primary: true,
      },
      {
        id: "s2",
        kind: "navigate",
        label: "查看 MR",
        title: "查看 MR !653",
        destination: "https://gitlab.example/mr/653",
      },
    ],
    facts: { files: 3, verifications: { passed: 1, failed: 0 } },
    createdAt: "2026-01-02T00:00:00Z",
  };
}

function makeSession(runId: string): AgentSession {
  return {
    id: `sess-${runId}`,
    projectId: "project-1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: "会话同步迁移",
    prompt: "把迁移推到 master",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    completedAt: "2026-01-02T00:00:00Z",
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
    sessionMetadata: null,
  };
}

function makeRun(runId: string): AgentRun {
  return {
    id: runId,
    sessionId: `sess-${runId}`,
    status: "completed",
    startedAt: "2026-01-02T00:00:00Z",
    completedAt: "2026-01-02T00:01:00Z",
    triggerMessageId: null,
    currentStep: 0,
    stopReason: null,
    model: null,
    metadata: {},
  };
}

beforeEach(() => {
  locale.value = "zh";
  startCloseoutStep.mockReset();
  startCloseoutStep.mockResolvedValue(undefined);
});

describe("SessionCloseoutCard", () => {
  it("renders the recap, ask and exactly two steps, then starts one", async () => {
    const runId = "run-start";
    const { container } = render(
      <SessionCloseoutCard
        session={makeSession(runId)}
        report={makeReport(runId)}
        run={makeRun(runId)}
        interactive
      />,
    );

    expect(
      screen.getByText("MR !653 已创建，master 还有一个存量编译问题。"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("要我顺手修掉 master 上的编译问题吗？"),
    ).toBeInTheDocument();
    expect(container.querySelectorAll(".session-closeout-btn")).toHaveLength(2);
    expect(screen.queryByText("先不处理")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "修复 master 存量编译问题" }),
    );
    await waitFor(() => expect(startCloseoutStep).toHaveBeenCalledTimes(1));
    expect(startCloseoutStep.mock.calls[0][0]).toMatchObject({
      step: { id: "s1" },
      zh: true,
    });

    
    expect(
      screen.getByText("MR !653 已创建，master 还有一个存量编译问题。"),
    ).toBeInTheDocument();
  });

  it("folds a live card to the mini receipt and reopens it", () => {
    const runId = "run-collapse";
    render(
      <SessionCloseoutCard
        session={makeSession(runId)}
        report={makeReport(runId)}
        run={makeRun(runId)}
        interactive
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "收起收尾" }));
    const receipt = screen.getByRole("button", { name: "展开收尾" });
    expect(receipt).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByText("MR !653 已创建，master 还有一个存量编译问题。"),
    ).toBeInTheDocument();
    
    expect(
      screen.queryByRole("button", { name: "修复 master 存量编译问题" }),
    ).toBeNull();
    fireEvent.click(receipt);
    expect(
      screen.getByRole("button", { name: "修复 master 存量编译问题" }),
    ).toBeInTheDocument();
  });

  it("keeps the card and shows an inline error when starting fails", async () => {
    const runId = "run-error";
    startCloseoutStep.mockRejectedValueOnce(new Error("网络不可用"));
    render(
      <SessionCloseoutCard
        session={makeSession(runId)}
        report={makeReport(runId)}
        run={makeRun(runId)}
        interactive
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "修复 master 存量编译问题" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "无法开始：网络不可用",
    );
    expect(
      screen.getByText("MR !653 已创建，master 还有一个存量编译问题。"),
    ).toBeInTheDocument();
  });

  it("keeps only the chosen step as a greyed checked pill", () => {
    const runId = "run-resolved";
    const report = makeReport(runId);
    report.decision = {
      stepId: "s1",
      kind: "new_session",
      label: "顺手修复",
      title: "修复 master 存量编译问题",
      at: "2026-01-02T00:02:00Z",
      targetSessionId: "sess-2",
    };
    const { container } = render(
      <SessionCloseoutCard
        session={makeSession(runId)}
        report={report}
        run={makeRun(runId)}
        interactive={false}
      />,
    );

    const chosen = screen.getByRole("button", {
      name: "打开新会话：修复 master 存量编译问题",
    });
    expect(chosen).toHaveAttribute("aria-pressed", "true");
    expect(chosen).toHaveClass("is-chosen");
    
    expect(chosen).not.toBeDisabled();
    expect(container.querySelector(".session-closeout-check")).not.toBeNull();
    
    expect(screen.queryByRole("button", { name: "查看 MR !653" })).toBeNull();
    expect(screen.queryByText("已选择")).toBeNull();
    expect(screen.queryByText("先不处理")).toBeNull();
  });

  it("renders an older undecided card as a read-only receipt", () => {
    const runId = "run-history";
    const { container } = render(
      <SessionCloseoutCard
        session={makeSession(runId)}
        report={makeReport(runId)}
        run={makeRun(runId)}
        interactive={false}
      />,
    );

    
    expect(
      screen.getByText("MR !653 已创建，master 还有一个存量编译问题。"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("要我顺手修掉 master 上的编译问题吗？"),
    ).toBeInTheDocument();
    expect(screen.getByText("已完成 · 3 个文件 · 1 项验证通过")).toBeInTheDocument();
    expect(container.querySelector(".session-closeout.is-mini")).not.toBeNull();
    
    expect(
      screen.queryByRole("button", { name: "修复 master 存量编译问题" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /已完成/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "展开收尾" })).toBeNull();
  });
});
