import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentGoalState, AgentSession } from "../../../adapters/transport/agentRuntime";
import { AppError } from "../../../shared/lib/appError";
import { GoalBar } from "../GoalBar";

const actions = vi.hoisted(() => ({
  updateSessionGoal: vi.fn(async () => undefined),
  deleteSessionGoal: vi.fn(async () => undefined),
  cancelSessionRun: vi.fn(async (): Promise<void> => {}),
}));

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));

vi.mock("../state/agentSessionStore", () => ({
  useAgentSessionStore: (selector: (state: typeof actions) => unknown) => selector(actions),
}));

const goal = (over: Partial<AgentGoalState> = {}): AgentGoalState => ({
  version: 2,
  objective: "Refactor the goal bar",
  doneWhen: "All four states render",
  status: "active",
  rounds: 3,
  maxRounds: 20,
  idleRounds: 0,
  updatedAt: new Date().toISOString(),
  ...over,
});

const session = (over: Partial<AgentGoalState> = {}, sessionOver: Record<string, unknown> = {}) =>
  ({
    id: "s1",
    status: "running",
    activeRunId: "run_1",
    sessionMetadata: { mode: "goal", goal: goal(over) },
    ...sessionOver,
  }) as unknown as AgentSession;

const bar = (value: AgentSession) => (
  <GoalBar session={value} goal={value.sessionMetadata!.goal!} onStop={actions.cancelSessionRun} />
);
const renderBar = (value: AgentSession) => render(bar(value));

beforeEach(() => {
  actions.updateSessionGoal.mockClear();
  actions.deleteSessionGoal.mockClear();
  actions.cancelSessionRun.mockClear();
});

describe("GoalBar row", () => {
  it("shows the state phrase, the objective and the elapsed time", () => {
    renderBar(session());
    expect(screen.getByText("goalStatusActive")).toBeInTheDocument();
    expect(screen.getByTitle("Refactor the goal bar")).toBeInTheDocument();
    expect(screen.getByText("goalDurationUnderMinute")).toBeInTheDocument();
  });

  it("renders saved elapsed time on a fresh mount while the goal is paused", () => {
    const value = session({ status: "paused" }, { status: "paused", activeRunId: null });
    value.sessionMetadata!.goalTiming = { elapsedMs: 180_000, runningSinceMs: null, runId: null };
    renderBar(value);
    expect(screen.getByText("goalDurationMinutes")).toBeInTheDocument();
  });

  it("offers pause, end and expand while running", () => {
    renderBar(session());
    expect(screen.getByLabelText("goalActionPause")).toBeInTheDocument();
    expect(screen.getByLabelText("goalActionEnd")).toBeEnabled();
    expect(screen.getByLabelText("goalActionExpand")).toBeInTheDocument();
    expect(screen.queryByLabelText("goalActionResume")).toBeNull();
  });

  it("hides pause and end once the goal is done", () => {
    renderBar(session({ status: "done" }, { status: "completed", activeRunId: null }));
    expect(screen.getByText("goalStatusDone")).toBeInTheDocument();
    expect(screen.queryByLabelText("goalActionPause")).toBeNull();
    expect(screen.queryByLabelText("goalActionEnd")).toBeNull();
    expect(screen.getByLabelText("goalActionExpand")).toBeInTheDocument();
  });

  it("only shows actionable controls when a paused goal is idle", () => {
    renderBar(session({ status: "paused" }, { status: "completed", activeRunId: null }));
    expect(screen.queryByLabelText("goalActionEnd")).toBeNull();
    expect(screen.getByLabelText("goalActionResume")).toBeEnabled();
  });

  it("pauses and resumes through the goal patch", async () => {
    const { rerender } = renderBar(session());
    fireEvent.click(screen.getByLabelText("goalActionPause"));
    await waitFor(() =>
      expect(actions.updateSessionGoal).toHaveBeenCalledWith("s1", { action: "pause" }),
    );

    rerender(bar(session({ status: "paused" })));
    const resume = screen.getByLabelText("goalActionResume");
    expect(resume).toBeEnabled();
    fireEvent.click(resume);
    await waitFor(() =>
      expect(actions.updateSessionGoal).toHaveBeenCalledWith("s1", { action: "resume" }),
    );
  });

  it("ends the running round through the dock action", async () => {
    renderBar(session());
    fireEvent.click(screen.getByLabelText("goalActionEnd"));
    await waitFor(() => expect(actions.cancelSessionRun).toHaveBeenCalledWith("s1"));
  });

  it("keeps the server state and reports a failed control", async () => {
    actions.updateSessionGoal.mockRejectedValueOnce(
      new AppError("no goal", { level: "business", statusCode: 400 }),
    );
    renderBar(session());
    fireEvent.click(screen.getByLabelText("goalActionPause"));
    expect(await screen.findByRole("alert")).toHaveTextContent("goalFailNoGoal");
    expect(screen.getByText("goalStatusActive")).toBeInTheDocument();
  });
});

describe("GoalBar detail", () => {
  it("puts the done-condition, rounds and check behind the expand button", () => {
    renderBar(
      session({
        rounds: 3,
        check: { note: "npm test -- goalBar green", at: new Date().toISOString() },
      }),
    );
    expect(screen.queryByText("All four states render")).toBeNull();
    fireEvent.click(screen.getByLabelText("goalActionExpand"));
    expect(screen.getByText("All four states render")).toBeInTheDocument();
    expect(screen.getByText("goalDetailDoneWhen")).toBeInTheDocument();
    expect(screen.getByText("goalRoundsUsed")).toBeInTheDocument();
    expect(screen.getByText("npm test -- goalBar green")).toBeInTheDocument();
    const expandNote = screen.getByRole("button", { name: "goalActionShowFullNote" });
    expect(document.getElementById(expandNote.getAttribute("aria-controls")!)).toHaveTextContent(
      "npm test -- goalBar green",
    );
    fireEvent.click(expandNote);
    expect(screen.getByRole("button", { name: "goalActionCollapseNote" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByLabelText("goalActionCollapse"));
    expect(screen.queryByText("All four states render")).toBeNull();
  });

  it("renames the check block to evidence once done", () => {
    renderBar(
      session(
        { status: "done", check: { note: "3 checks passed", at: new Date().toISOString() } },
        { status: "completed", activeRunId: null },
      ),
    );
    fireEvent.click(screen.getByLabelText("goalActionExpand"));
    expect(screen.getByText("goalDetailEvidence")).toBeInTheDocument();
    expect(screen.queryByText("goalDetailCheck")).toBeNull();
  });

  it("shows the server reason verbatim for paused and blocked goals", () => {
    renderBar(
      session(
        { status: "paused", reason: "Paused by the user." },
        { status: "completed", activeRunId: null },
      ),
    );
    fireEvent.click(screen.getByLabelText("goalActionExpand"));
    expect(screen.getByText("Paused by the user.")).toBeInTheDocument();
  });

  it("warns when the limit is below the rounds used", () => {
    renderBar(session({ rounds: 20, maxRounds: 5 }));
    fireEvent.click(screen.getByLabelText("goalActionExpand"));
    expect(screen.getByText("goalRoundsOverLimit")).toBeInTheDocument();
  });

  it("saves an edit through the goal patch", async () => {
    renderBar(session());
    fireEvent.click(screen.getByLabelText("goalActionExpand"));
    fireEvent.click(screen.getByText("goalActionEdit"));
    fireEvent.change(screen.getByDisplayValue("Refactor the goal bar"), {
      target: { value: "Refactor the goal bar and the dock" },
    });
    fireEvent.click(screen.getByText("goalActionSave"));
    await waitFor(() =>
      expect(actions.updateSessionGoal).toHaveBeenCalledWith("s1", {
        action: "edit",
        objective: "Refactor the goal bar and the dock",
        doneWhen: "All four states render",
        maxRounds: 20,
      }),
    );
  });

  it("deletes only after a second click", async () => {
    renderBar(session());
    fireEvent.click(screen.getByLabelText("goalActionExpand"));
    fireEvent.click(screen.getByText("goalActionDelete"));
    expect(actions.deleteSessionGoal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "goalActionCancel" }));
    expect(screen.queryByText("goalActionDeleteConfirm")).toBeNull();
    fireEvent.click(screen.getByText("goalActionDelete"));
    fireEvent.click(screen.getByText("goalActionDeleteConfirm"));
    await waitFor(() => expect(actions.deleteSessionGoal).toHaveBeenCalledWith("s1"));
  });
});
