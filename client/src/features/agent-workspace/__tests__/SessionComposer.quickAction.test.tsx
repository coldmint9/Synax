import { mediaDraftItems } from "../../media/useMediaDraft";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentRuntimeApi, type AgentSession } from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useAgentDockStore } from "../state/agentDockStore";
import { resetSessionComposerDrafts } from "../state/sessionComposerDraftStore";
import { useSessionComposerSelections } from "../useSessionComposerSelection";
import {
  clearDraftComposer,
  loadDraftComposerContext,
} from "../state/draftComposerStore";
import { SessionComposer } from "../SessionComposer";
import type { ReactNode } from "react";
import type { ComposerCommands } from "../composer/AgentComposer";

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
    commands?: ComposerCommands;
    modeControl?: ReactNode;
    content: string;
    onContentChange: (value: string) => void;
    onSubmit: () => void;
    disabled: boolean;
  }) => (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {props.modeControl}
      {props.commands?.header}
      {props.commands?.trigger}
      <textarea
        ref={props.commands?.inputRef}
        aria-label="Message"
        value={props.content}
        disabled={props.disabled}
        onChange={(event) => props.onContentChange(event.target.value)}
      />
      <button type="submit" disabled={props.disabled}>
        Send
      </button>
    </form>
  ),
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

const renderDraft = () =>
  render(
    <MemoryRouter>
      <SessionComposer projectId="p1" layout="centered" />
    </MemoryRouter>,
  );

const removeButton = () =>
  screen.queryByRole("button", { name: /Remove quick action: Visual explainer/ });

const attachVisualExplainer = async () => {
  fireEvent.click(screen.getByRole("button", { name: /Visual explainer/ }));
  await screen.findByRole("button", {
    name: /Remove quick action: Visual explainer/,
  });
};

beforeEach(() => {
  resetSessionComposerDrafts();
  mediaDraftItems.reset();
  vi.restoreAllMocks();
  clearDraftComposer("p1");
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
  vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({ interactions: [] });
  vi.spyOn(agentRuntimeApi, "listInputQueue").mockResolvedValue({ items: [] });
  vi.spyOn(agentRuntimeApi, "listBackends").mockResolvedValue({ items: [] });
});

describe("SessionComposer quick action attachment", () => {
  it("attaches a procedure without caching the choice", async () => {
    renderDraft();
    await attachVisualExplainer();

    
    expect(localStorage.getItem("synax-quick-action-v1")).toBeNull();
    expect(loadDraftComposerContext("p1")).toEqual({ parts: [], references: [] });
  });

  it("opens the next new session with nothing attached", async () => {
    const first = renderDraft();
    await attachVisualExplainer();

    first.unmount();
    clearDraftComposer("p1");

    renderDraft();
    expect(removeButton()).not.toBeInTheDocument();
  });

  it("removes the attachment from the composer", async () => {
    renderDraft();
    await attachVisualExplainer();

    fireEvent.click(
      screen.getByRole("button", { name: /Remove quick action: Visual explainer/ }),
    );

    await waitFor(() => expect(removeButton()).not.toBeInTheDocument());
  });
});
