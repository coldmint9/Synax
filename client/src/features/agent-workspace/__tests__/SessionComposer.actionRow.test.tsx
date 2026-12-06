import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useAgentDockStore } from "../state/agentDockStore";
import { resetSessionComposerDrafts } from "../state/sessionComposerDraftStore";
import { useSessionComposerSelections } from "../useSessionComposerSelection";
import { SessionComposer } from "../SessionComposer";

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));
vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: () => vi.fn(),
}));
vi.mock("../../../adapters/transport/sessionLiveClient", () => ({
  ensureSessionLiveSubscription: vi.fn(),
  releaseSessionLiveSubscription: vi.fn(),
}));
vi.mock("../../settings/useConfig", () => ({
  useConfig: () => ({
    providers: [{ id: "api", kind: "api" }],
    globalConfig: null,
    effectiveConfig: null,
  }),
}));
vi.mock("../composer/AgentComposer", () => ({
  AgentComposer: (props: {
    commands?: { header?: ReactNode; trigger?: ReactNode };
    modeControl?: ReactNode;
  }) => (
    <form>
      {props.modeControl}
      {props.commands?.header}
      {props.commands?.trigger}
      <textarea aria-label="Message" />
    </form>
  ),
}));


vi.mock("../git-actions/ComposerGitActions", () => ({
  default: () => null,
}));

const session: AgentSession = {
  id: "s1",
  projectId: "p1",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "synax",
  status: "completed",
  title: null,
  prompt: "Task",
  contextSnapshotId: null,
  thinkingMode: "standard",
  createdAt: "",
  updatedAt: "",
  completedAt: null,
  resultSummary: null,
  blockedReason: null,
  skillIds: [],
  activeRunId: null,
  pendingResumeToken: null,
  model: "test-model",
  sessionMetadata: { mode: "chat" },
};

beforeEach(() => {
  resetSessionComposerDrafts();
  vi.restoreAllMocks();
  useSessionComposerSelections.setState({
    selections: {},
    lastSubmittedByProject: {},
  });
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    sessions: [session],
    selectedSessionId: "s1",
  });
  useAgentDockStore.setState({
    composerProviderId: "api",
    composerModelId: "test-model",
    composerReasoningEffort: "high",
  });
  vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
    interactions: [],
  });
  vi.spyOn(agentRuntimeApi, "listInputQueue").mockResolvedValue({ items: [] });
  vi.spyOn(agentRuntimeApi, "listBackends").mockResolvedValue({ items: [] });
});

function renderComposer(props: {
  readingHistory?: boolean;
  session?: AgentSession;
  layout?: "footer" | "centered" | "focusRail";
}) {
  return render(
    <MemoryRouter>
      <SessionComposer
        session={props.session ?? session}
        projectId="p1"
        readingHistory={props.readingHistory}
        layout={props.layout}
      />
    </MemoryRouter>,
  );
}

describe("SessionComposer action row", () => {
  it("offers no Commit or Push entry and leaves the action row empty", () => {
    renderComposer({ layout: "footer" });

    expect(screen.queryByRole("button", { name: /Commit|Push/ })).toBeNull();
    expect(document.querySelector(".agent-session-action-row")?.childElementCount ?? 0).toBe(0);
  });
});
