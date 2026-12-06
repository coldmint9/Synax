import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AgentPlanArtifact } from "../../../adapters/transport/agentRuntime";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { SessionPlansCard } from "../SessionPlansCard";
import { PlanViewer } from "../PlanViewer";
import {
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "../state/sessionWorkspaceStore";

function planFixture(
  revision: number,
  overrides: Partial<AgentPlanArtifact> = {},
): AgentPlanArtifact {
  return {
    id: `plan-${revision}`,
    sessionId: "session-1",
    projectId: "proj-1",
    revision,
    status: "saved",
    title: `Plan revision ${revision}`,
    objective: "Ship the drawer card.",
    steps: [
      {
        id: "step-1",
        title: "Read the plan store",
        description: "Find the revision list.",
        dependsOn: [],
        expectedFiles: [],
      },
    ],
    acceptanceCriteria: ["Revisions are listed"],
    humanAcceptanceCriteria: [],
    assumptions: [],
    risks: [],
    createdAt: "2026-11-05T06:00:00.000Z",
    updatedAt: "2026-11-05T06:30:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  useSessionWorkspaceStore.setState({ layouts: {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SessionPlansCard", () => {
  it("renders nothing while the conversation has no plan", () => {
    const { container } = render(
      <SessionPlansCard sessionId="session-1" plans={[]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("lists every revision with its state and marks the current one", () => {
    render(
      <SessionPlansCard
        sessionId="session-1"
        plans={[planFixture(2), planFixture(1, { status: "superseded" })]}
        currentRevision={2}
      />,
    );

    const rows = screen.getAllByRole("button", { name: /查看计划/ });
    expect(rows).toHaveLength(2);
    expect(screen.getByText("Plan revision 2")).toBeInTheDocument();
    expect(screen.getByText("Plan revision 1")).toBeInTheDocument();
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    expect(rows[1]).not.toHaveAttribute("aria-current");
    expect(screen.getByText(/已批准|已保存/)).toBeInTheDocument();
    expect(screen.getByText(/已取代/)).toBeInTheDocument();
  });

  it("opens the clicked revision as a plan tab", () => {
    render(
      <SessionPlansCard
        sessionId="session-1"
        plans={[planFixture(3), planFixture(2)]}
        currentRevision={3}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "查看计划 v2: Plan revision 2" }),
    );

    const layout = workspaceLayoutOf(useSessionWorkspaceStore.getState());
    expect(layout.tabs).toEqual([
      expect.objectContaining({
        kind: "plan",
        title: "计划 v2",
        plan: { sessionId: "session-1", revision: 2 },
      }),
    ]);
    expect(layout.activeTabId).toBe("plan:session-1:2");
  });
});

describe("PlanViewer", () => {
  it("reads one revision and renders it as a document", async () => {
    const getSessionPlanRevision = vi
      .spyOn(agentRuntimeApi, "getSessionPlanRevision")
      .mockResolvedValue({ plan: planFixture(2) });

    render(<PlanViewer sessionId="session-1" revision={2} />);

    expect(await screen.findByRole("heading", { name: "Plan revision 2" })).toBeInTheDocument();
    expect(getSessionPlanRevision).toHaveBeenCalledWith("session-1", 2);
    expect(screen.getByText("Ship the drawer card.")).toBeInTheDocument();
    expect(screen.getByText("Read the plan store")).toBeInTheDocument();
    expect(screen.getByText("Revisions are listed")).toBeInTheDocument();
  });
});
