import type { ReactNode } from "react";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useAgentDockStore } from "../state/agentDockStore";
import { resetSessionComposerDrafts } from "../state/sessionComposerDraftStore";
import {
  rememberLastComposerMode,
  useComposerModePreference,
} from "../state/composerModePreference";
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

beforeEach(() => {
  localStorage.clear();
  resetSessionComposerDrafts();
  vi.restoreAllMocks();
  useComposerModePreference.setState({ lastMode: "chat" });
  useSessionComposerSelections.setState({
    selections: {},
    lastSubmittedByProject: {},
  });
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    sessions: [],
    selectedSessionId: null,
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

function renderDraft() {
  const view = render(
    <MemoryRouter>
      <SessionComposer session={undefined} projectId="p1" />
    </MemoryRouter>,
  );
  const mode = () =>
    view.container.querySelector("[data-composer-mode]")?.getAttribute(
      "data-composer-mode",
    );
  return { ...view, mode };
}

describe("new-session composer mode memory", () => {
  it("opens in chat while the user has never picked a mode", () => {
    const { mode } = renderDraft();
    expect(mode()).toBe("chat");
  });

  it("opens in the mode picked last", () => {
    rememberLastComposerMode("super");
    const { mode } = renderDraft();
    expect(mode()).toBe("super");
  });

  it("keeps the picked mode across a remount, so a window switch inherits it", () => {
    rememberLastComposerMode("super");
    const first = renderDraft();
    expect(first.mode()).toBe("super");
    first.unmount();

    const second = renderDraft();
    expect(second.mode()).toBe("super");
  });

  it("returns to chat once the user picks chat again", () => {
    rememberLastComposerMode("super");
    rememberLastComposerMode("chat");
    const { mode } = renderDraft();
    expect(mode()).toBe("chat");
  });
});
