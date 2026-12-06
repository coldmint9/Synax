import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  agentRuntimeApi as api,
  type SessionEnvironmentOutputs,
  type SessionEnvironmentRoot,
  type SessionEnvironmentRoots,
  type SessionEnvironmentSubagents,
  type WorkspaceGitChanges,
} from "../../../adapters/transport/agentRuntime";
import { notifyWorkspaceProjectsChanged } from "../../workspace/workspaceProjectEvents";
import {
  SessionEnvironmentProvider,
  useSessionWorkspaceEnvironment,
} from "../SessionEnvironmentContext";
import { invalidateSessionEnvironmentCards } from "../useSessionEnvironment";
import { invalidateWorkspaceGit } from "../workspaceGitStore";

vi.mock("../../../app/layouts/CachedWorkbenchPage", () => ({
  useWorkbenchPageActive: () => true,
}));
vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: () => () => {},
}));

const WORKSPACE = "workspace";

function roots(names: string[]): SessionEnvironmentRoots {
  const repositories: SessionEnvironmentRoot[] = names.map((name, index) => ({
    rootId: name,
    name,
    role: index === 0 ? "primary" : "reference",
    status: "ready",
    workspacePath: `/ws/${name}`,
  }));
  return {
    sessionId: "s",
    projectId: WORKSPACE,
    workspacePath: "/ws/frontend",
    repositories,
    refreshedAt: "first",
  };
}

const gitChanges = (): WorkspaceGitChanges => ({
  projectId: WORKSPACE,
  revision: "rev-1",
  unchanged: false,
  repositories: [],
  refreshedAt: "first",
});

const outputs = (): SessionEnvironmentOutputs => ({
  sessionId: "s",
  projectId: WORKSPACE,
  primaryRootId: "frontend",
  byRoot: {},
  editedPathsByRoot: {},
  refreshedAt: "first",
});
const subagents = (): SessionEnvironmentSubagents => ({
  sessionId: "s",
  subagents: [],
  refreshedAt: "first",
});


function ProjectList() {
  const { environment } = useSessionWorkspaceEnvironment("s");
  return (
    <p data-testid="projects">
      {environment?.repositories.map((repository) => repository.name).join(",") ??
        ""}
    </p>
  );
}

function Shell({ sessionId }: { sessionId: string | null }) {
  return (
    <SessionEnvironmentProvider sessionId={sessionId} projectId={WORKSPACE}>
      <ProjectList />
    </SessionEnvironmentProvider>
  );
}

function mockRuntime() {
  vi.spyOn(api, "getWorkspaceGitChanges").mockResolvedValue(gitChanges());
  vi.spyOn(api, "getSessionEnvironmentOutputs").mockResolvedValue(outputs());
  vi.spyOn(api, "getSessionEnvironmentSubagents").mockResolvedValue(subagents());
  return vi.spyOn(api, "getSessionEnvironmentRoots");
}

beforeEach(() => {
  invalidateSessionEnvironmentCards();
  invalidateWorkspaceGit();
});

afterEach(() => {
  cleanup();
  invalidateSessionEnvironmentCards();
  vi.restoreAllMocks();
});

it("shows the managed project list as soon as the change is announced", async () => {
  const getRoots = mockRuntime().mockResolvedValue(roots(["frontend"]));
  render(<Shell sessionId="s" />);
  await waitFor(() =>
    expect(screen.getByTestId("projects")).toHaveTextContent("frontend"),
  );
  expect(getRoots).toHaveBeenCalledTimes(1);

  getRoots.mockResolvedValue(roots(["frontend", "api"]));
  act(() => notifyWorkspaceProjectsChanged(WORKSPACE));

  await waitFor(() =>
    expect(screen.getByTestId("projects")).toHaveTextContent("frontend,api"),
  );
  expect(getRoots).toHaveBeenCalledTimes(2);

  
  act(() => notifyWorkspaceProjectsChanged("elsewhere"));
  await waitFor(() => expect(getRoots).toHaveBeenCalledTimes(2));
});

it("serves the new list to a column that returns from the manager route", async () => {
  const getRoots = mockRuntime().mockResolvedValue(roots(["frontend"]));
  const view = render(<Shell sessionId="s" />);
  await waitFor(() =>
    expect(screen.getByTestId("projects")).toHaveTextContent("frontend"),
  );

  
  view.rerender(<Shell sessionId={null} />);
  getRoots.mockResolvedValue(roots(["frontend", "api"]));
  act(() => notifyWorkspaceProjectsChanged(WORKSPACE));

  
  view.rerender(<Shell sessionId="s" />);
  await waitFor(() =>
    expect(screen.getByTestId("projects")).toHaveTextContent("frontend,api"),
  );
  expect(getRoots).toHaveBeenCalledTimes(2);
});
