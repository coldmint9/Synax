import { resetSessionComposerDrafts } from "../state/sessionComposerDraftStore";
import { mediaDraftItems } from "../../media/useMediaDraft";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import {
  runtimeMedia,
  type RuntimeAsset,
} from "../../../adapters/transport/runtimeMedia";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useAgentDockStore } from "../state/agentDockStore";
import {
  clearDraftComposer,
  loadDraftComposer,
  loadDraftComposerContext,
  saveDraftComposerContext,
} from "../state/draftComposerStore";
import { SessionComposer } from "../SessionComposer";
import { useSessionComposerSelections } from "../useSessionComposerSelection";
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
        onKeyDown={(event) => props.commands?.onKeyDown(event)}
        onChange={(event) => {
          props.onContentChange(event.target.value);
          props.commands?.onInput(
            event.target.value,
            event.target.selectionStart,
          );
        }}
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
      <SessionComposer projectId="p1" />
    </MemoryRouter>,
  );

const typeDraft = async (value: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value },
  });
  await waitFor(() => expect(loadDraftComposer("p1")).toBe(value));
};

const ASSET_ID = "asset_0f0e0d0c0b0a09080706050403020100";
const asset: RuntimeAsset = {
  id: ASSET_ID,
  projectId: "p1",
  filename: "shot.png",
  mediaType: "image/png",
  size: 3,
  sha256: "aa",
  createdAt: "2026-01-01T00:00:00Z",
};
const cachedContext = {
  parts: [{ type: "image" as const, assetId: ASSET_ID }],
  references: [{ kind: "skill" as const, id: "sk1", label: "Skill" }],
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
  vi.spyOn(agentRuntimeApi, "listInteractions").mockResolvedValue({
    interactions: [],
  });
  vi.spyOn(agentRuntimeApi, "listInputQueue").mockResolvedValue({ items: [] });
  vi.spyOn(agentRuntimeApi, "listBackends").mockResolvedValue({ items: [] });
});

describe("SessionComposer draft cache", () => {
  it("keeps new-session input across unmount/remount", async () => {
    const first = renderDraft();
    await typeDraft("Remember me");
    first.unmount();

    renderDraft();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Remember me",
    );
  });

  it("drops the cached draft once the new session is submitted", async () => {
    vi.spyOn(agentRuntimeApi, "createSession").mockResolvedValue({
      session,
      context: null,
      profile: {} as never,
    });
    const send = vi.fn(async () => {});
    useAgentSessionStore.setState({ sendSessionMessage: send });

    renderDraft();
    await typeDraft("Remember me");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(loadDraftComposer("p1")).toBe(""));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    expect(send).toHaveBeenCalledWith(
      session.id,
      expect.objectContaining({ message: "Remember me" }),
    );
  });

  it("clears the new-session draft as soon as it is sent, not when it is created", async () => {
    let release!: (value: {
      session: AgentSession;
      context: null;
      profile: never;
    }) => void;
    vi.spyOn(agentRuntimeApi, "createSession").mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }) as never,
    );
    useAgentSessionStore.setState({ sendSessionMessage: vi.fn(async () => {}) });

    renderDraft();
    await typeDraft("Send me");

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(""),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () =>
      release({ session, context: null, profile: {} as never }),
    );
  });

  it("keeps the cached draft when the submit fails", async () => {
    renderDraft();
    await typeDraft("Keep me");

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Keep me",
    );
    expect(loadDraftComposer("p1")).toBe("Keep me");
  });

  it("never reopens a draft with the procedure still attached", async () => {
    const centered = () =>
      render(
        <MemoryRouter>
          <SessionComposer projectId="p1" layout="centered" />
        </MemoryRouter>,
      );
    const first = centered();
    fireEvent.click(screen.getByRole("button", { name: /Investigate a bug/ }));
    await screen.findByRole("button", {
      name: /Remove quick action: Investigate a bug/,
    });
    expect(loadDraftComposerContext("p1")).toEqual({ parts: [], references: [] });
    first.unmount();

    centered();
    expect(
      await screen.findByRole("textbox", { name: "Message" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Remove quick action/ }),
    ).not.toBeInTheDocument();
  });

  it("restores cached attachments and references without re-uploading", async () => {
    saveDraftComposerContext("p1", cachedContext);
    const metadata = vi
      .spyOn(runtimeMedia, "metadata")
      .mockResolvedValue({ asset });
    const upload = vi.spyOn(runtimeMedia, "upload");

    renderDraft();
    await typeDraft("With context");

    await waitFor(() =>
      expect(loadDraftComposerContext("p1")).toEqual(cachedContext),
    );
    expect(metadata).toHaveBeenCalledWith(ASSET_ID);
    expect(upload).not.toHaveBeenCalled();
  });

  it("drops cached attachments whose assets no longer resolve", async () => {
    saveDraftComposerContext("p1", cachedContext);
    vi.spyOn(runtimeMedia, "metadata").mockRejectedValue(new Error("gone"));
    const upload = vi.spyOn(runtimeMedia, "upload");

    renderDraft();
    await typeDraft("Stale file");

    await waitFor(() =>
      expect(loadDraftComposerContext("p1").parts).toEqual([]),
    );
    expect(loadDraftComposerContext("p1").references).toEqual(
      cachedContext.references,
    );
    expect(upload).not.toHaveBeenCalled();
  });

  it("clears the cached attachments and references once submitted", async () => {
    saveDraftComposerContext("p1", cachedContext);
    vi.spyOn(runtimeMedia, "metadata").mockResolvedValue({ asset });
    vi.spyOn(agentRuntimeApi, "createSession").mockResolvedValue({
      session,
      context: null,
      profile: {} as never,
    });
    useAgentSessionStore.setState({ sendSessionMessage: vi.fn(async () => {}) });

    renderDraft();
    await typeDraft("With context");
    await waitFor(() =>
      expect(loadDraftComposerContext("p1")).toEqual(cachedContext),
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(loadDraftComposerContext("p1")).toEqual({
        parts: [],
        references: [],
      }),
    );
    expect(loadDraftComposer("p1")).toBe("");
  });
});
