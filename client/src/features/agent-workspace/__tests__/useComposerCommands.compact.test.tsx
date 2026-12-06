import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentRuntimeApi, type TurnReference } from "../../../adapters/transport/agentRuntime";
import { findQuickAction, type QuickAction } from "../../quick-actions/quickActions";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useComposerCommands } from "../useComposerCommands";

vi.mock("../ComposerContextPicker", () => ({
  ComposerContextPicker: () => <button type="button">context</button>,
}));

const live = vi.hoisted(() => ({
  subscribe: vi.fn(() => vi.fn()),
}));
vi.mock("../../../adapters/transport/sessionLiveClient", () => ({
  addSessionLiveListener: live.subscribe,
}));

function Harness({
  backendId = "native",
  quickActions,
  onQuickActionAttach,
}: {
  backendId?: string;
  quickActions?: readonly QuickAction[];
  onQuickActionAttach?: (action: QuickAction) => void;
}) {
  const [content, setContent] = useState("");
  const [references, setReferences] = useState<TurnReference[]>([]);
  const commands = useComposerCommands({
    projectId: "p",
    sessionId: "s",
    backendId,
    model: "custom-api:1/test-model",
    content,
    setContent,
    references,
    setReferences,
    mode: "chat",
    pendingMode: null,
    modeEnabled: true,
    modeSwitchDeferred: false,
    compactDisabled: false,
    quickActions,
    onQuickActionAttach,
    onModeChange: async () => {},
    disabled: false,
  });
  return (
    <div>
      {commands.header}
      {commands.trigger}
      <textarea
        ref={commands.inputRef}
        aria-label="输入"
        value={content}
        onChange={(event) => {
          setContent(event.target.value);
          commands.onInput(event.target.value, event.target.selectionStart);
        }}
        onKeyDown={(event) => {
          commands.onKeyDown(event);
        }}
      />
      {commands.menu}
    </div>
  );
}

beforeEach(() => {
  live.subscribe.mockClear();
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    selectedSessionId: "s",
    contextCompactionNotice: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("slash command actions", () => {
  it("compacts directly and reports the result in one line", async () => {
    const compact = vi
      .spyOn(agentRuntimeApi, "compactContext")
      .mockResolvedValue({ accepted: true, status: "compacting" });
    render(<Harness />);
    const input = screen.getByRole("textbox", { name: "输入" });
    await userEvent.type(input, "/compact");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(compact).toHaveBeenCalledWith("s", "custom-api:1/test-model"),
    );
    expect(
      useAgentSessionStore.getState().contextCompactionNotice,
    ).toMatchObject({ status: "running" });
    expect(screen.getByRole("status")).toHaveTextContent("正在压缩上下文");
    expect(live.subscribe).toHaveBeenCalledWith("s", expect.any(Function));

    act(() =>
      useAgentSessionStore.setState({
        contextCompactionNotice: {
          status: "completed",
          originalTokens: 128000,
          compressedTokens: 42000,
          messageCount: 26,
        },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("上下文已压缩"),
    );
    expect(screen.getByRole("status")).toHaveTextContent(/128\.0K → 42\.0K/);
    expect(screen.getByRole("status")).toHaveTextContent("26 条消息");
  });

  it("does not compact when the backend manages its own context", async () => {
    const compact = vi.spyOn(agentRuntimeApi, "compactContext");
    render(<Harness backendId="codex" />);
    const input = screen.getByRole("textbox", { name: "输入" });
    await userEvent.type(input, "/compact");
    const option = screen.getByRole("option", { name: /压缩上下文/ });
    expect(option).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Enter}");
    expect(compact).not.toHaveBeenCalled();
    expect(useAgentSessionStore.getState().contextCompactionNotice).toBeNull();
  });

  it("attaches a procedure instead of starting it", async () => {
    const onQuickActionAttach = vi.fn();
    const review = findQuickAction("code-review");
    if (!review) throw new Error("code-review procedure is missing");
    render(
      <Harness
        quickActions={[review]}
        onQuickActionAttach={onQuickActionAttach}
      />,
    );
    const input = screen.getByRole("textbox", { name: "输入" });
    await userEvent.type(input, "/review");
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(onQuickActionAttach).toHaveBeenCalledWith(
        expect.objectContaining({ id: "code-review" }),
      ),
    );
    expect((input as HTMLTextAreaElement).value).toBe("");
  });
});

describe("slash command scope", () => {
  it("stays closed for a slash typed after the message head", async () => {
    render(<Harness />);
    const input = screen.getByRole("textbox", { name: "输入" });
    await userEvent.type(input, "看下 /compact");
    expect((input as HTMLTextAreaElement).value).toBe("看下 /compact");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
