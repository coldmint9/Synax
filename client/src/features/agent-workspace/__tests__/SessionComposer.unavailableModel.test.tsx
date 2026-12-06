import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useAgentDockStore } from "../state/agentDockStore";
import { resetSessionComposerDrafts } from "../state/sessionComposerDraftStore";
import {
  sessionComposerSelectionKey,
  useSessionComposerSelections,
} from "../useSessionComposerSelection";
import { SessionComposer } from "../SessionComposer";

const env = vi.hoisted(() => ({
  providers: [
    {
      id: "custom-api:live",
      label: "Live",
      status: "live",
      kind: "api",
      caps: { canFollowUp: true, canCancel: true },
      models: [{ id: "live-chat", label: "Live Chat", isDefault: true }],
    },
  ],
  config: {
    providers: [
      {
        id: "custom-api:live",
        label: "Live",
        status: "live",
        kind: "api",
        caps: { canFollowUp: true, canCancel: true },
        models: [{ id: "live-chat", label: "Live Chat", isDefault: true }],
      },
    ],
    providerConnections: {
      "custom-api:live": { providerId: "custom-api:live", apiKeyMasked: "****" },
    },
    defaultApiProviderId: "custom-api:live",
  },
}));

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
    providers: env.providers,
    globalConfig: env.config,
    effectiveConfig: null,
  }),
}));
vi.mock("../composer/AgentComposer", () => ({
  AgentComposer: (props: {
    commands?: { header?: unknown; trigger?: unknown };
    modeControl?: unknown;
    content: string;
    onContentChange: (value: string) => void;
    onSubmit: () => void;
  }) => (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {props.modeControl as never}
      {props.commands?.header as never}
      <textarea
        aria-label="Message"
        value={props.content}
        onChange={(event) => props.onContentChange(event.target.value)}
      />
      <button type="submit">Send</button>
    </form>
  ),
}));
vi.mock("../git-actions/ComposerGitActions", () => ({
  default: () => <span />,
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
  model: "custom-api:live/live-chat",
  sessionMetadata: { mode: "chat" },
};

const unavailableNotice =
  "Selected model custom-api:gone/ghost-chat is unavailable right now. Choose another model.";

function renderComposer() {
  return render(
    <MemoryRouter>
      <SessionComposer session={session} projectId="p1" />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetSessionComposerDrafts();
  vi.restoreAllMocks();
  useSessionComposerSelections.setState({
    selections: {
      [sessionComposerSelectionKey("p1", "s1", "native")]: {
        providerId: "custom-api:gone",
        modelId: "ghost-chat",
        capability: "chat",
      },
    },
    lastSubmittedByProject: {},
  });
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    sessions: [session],
    selectedSessionId: "s1",
  });
  useAgentDockStore.setState({ composerReasoningEffort: "high" });
  vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
    interactions: [],
  });
  vi.spyOn(agentRuntimeApi, "listInputQueue").mockResolvedValue({ items: [] });
  vi.spyOn(agentRuntimeApi, "listBackends").mockResolvedValue({ items: [] });
});

describe("SessionComposer unavailable model", () => {
  it("names the unusable selection instead of silently running another provider", () => {
    renderComposer();
    expect(screen.getByText(unavailableNotice)).toBeInTheDocument();
  });

  it("refuses the send and keeps the draft", async () => {
    const submitRun = vi
      .spyOn(agentRuntimeApi, "submitRun")
      .mockResolvedValue({} as never);
    renderComposer();

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findAllByText(unavailableNotice)).toHaveLength(2);
    expect(submitRun).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Message")).toHaveValue("hello");
  });
});
