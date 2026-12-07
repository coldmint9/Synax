import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SessionModePicker } from "../SessionModePicker";
import { AgentComposer } from "../composer/AgentComposer";

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));
vi.mock("../composer/ComposerAttachMenu", () => ({
  ComposerAttachMenu: () => <button>Attach</button>,
}));
vi.mock("../composer/ComposerPermissionPicker", () => ({
  ComposerPermissionPicker: () => <button>Permission</button>,
}));
vi.mock("../composer/ComposerModelPicker", () => ({
  ComposerModelPicker: () => <button>Model</button>,
}));
vi.mock("../composer/ComposerEffortPicker", () => ({
  ComposerEffortPicker: () => <button>Effort</button>,
}));

const props = {
  projectId: "p1",
  content: "",
  onContentChange: vi.fn(),
  onSubmit: vi.fn(),
  providerId: null,
  modelId: null,
  onModelSelect: vi.fn(),
  providers: [],
  globalConfig: null,
  documentId: null,
  onDocumentChange: vi.fn(),


  documents: [],
  skillIds: [],
  onSkillIdsChange: vi.fn(),
  reasoningEffort: "high" as const,
  onReasoningEffortChange: vi.fn(),
  permissionTier: "auto" as const,
  onPermissionTierChange: vi.fn(),
};

describe("compact session mode control", () => {
  it.each([false, true])(
    "keeps the placeholder clean and never shows a hover hint (expanded=%s)",
    async (expanded) => {
      render(
        <AgentComposer
          {...props}
          defaultExpanded={expanded}
          placeholder="Ask Synax…"
          commands={{
            inputRef: { current: null },
            onInput: vi.fn(),
            onKeyDown: () => false,
            header: null,
            trigger: null,
            open: false,
            listId: "commands",
          }}
        />,
      );
      expect(screen.getByRole("textbox")).toHaveAttribute(
        "placeholder",
        "Ask Synax…",
      );
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
      await userEvent.hover(screen.getByRole("textbox"));
      await waitFor(() =>
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument(),
      );
    },
  );

  it("renders no keyboard hint surface or description for the editor", () => {
    render(
      <AgentComposer
        {...props}
        defaultExpanded
        placeholder="An idea, a question, a place to begin…"
        commands={{
          inputRef: { current: null },
          onInput: vi.fn(),
          onKeyDown: () => false,
          header: null,
          trigger: null,
          open: false,
          listId: "commands",
        }}
      />,
    );
    const input = screen.getByRole("textbox");
    expect(input).toHaveAttribute(
      "placeholder",
      "An idea, a question, a place to begin…",
    );
    expect(input).not.toHaveAttribute("aria-describedby");
    expect(input).not.toHaveAttribute("title");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(document.querySelector(".sr-only")).toBeNull();
    expect(
      document.querySelector(".session-composer-keyboard-hints"),
    ).toBeNull();
  });

  it("labels direct guidance and keeps the next draft editable while receipt is pending", () => {
    const onContentChange = vi.fn();
    const onSubmit = vi.fn();
    const view = render(<AgentComposer {...props} content="Check the database" isGenerating queueWhileGenerating
      steerWhileGenerating onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "Guide the next step" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    view.rerender(<AgentComposer {...props} isGenerating disabled submitting editWhileSubmitting
      onContentChange={onContentChange} onSubmit={onSubmit} />);
    const editor = screen.getByRole("textbox");
    expect(editor).not.toHaveAttribute("readonly");
    fireEvent.change(editor, { target: { value: "Next draft" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onContentChange).toHaveBeenCalledWith("Next draft");
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("turns the stop action into a pulsing queue-send action only while new input is present", async () => {
    const onStop = vi.fn(),
      onSubmit = vi.fn();
    const view = render(
      <AgentComposer
        {...props}
        isGenerating
        queueWhileGenerating
        onStop={onStop}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByRole("button", { name: "agentStop" })).toBeEnabled();
    view.rerender(
      <AgentComposer
        {...props}
        content="Next task"
        isGenerating
        queueWhileGenerating
        onStop={onStop}
        onSubmit={onSubmit}
      />,
    );
    const send = screen.getByRole("button", { name: "inputQueueSend" });
    expect(send).toHaveAttribute("data-queue-ready", "true");
    expect(
      screen.queryByRole("button", { name: "agentStop" }),
    ).not.toBeInTheDocument();
    await userEvent.click(send);
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onStop).not.toHaveBeenCalled();
    view.rerender(
      <AgentComposer
        {...props}
        content="  "
        isGenerating
        queueWhileGenerating
        onStop={onStop}
        onSubmit={onSubmit}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "agentStop" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("keeps the stop action when queuing is unavailable", () => {
    render(
      <AgentComposer
        {...props}
        content="Next task"
        isGenerating
        disabled
        onStop={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "agentStop" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "inputQueueSend" }),
    ).not.toBeInTheDocument();
  });
  it.each([false, true])(
    "keeps the optional control inside the shared composer (expanded=%s)",
    (expanded) => {
      const { container } = render(
        <AgentComposer
          {...props}
          defaultExpanded={expanded}
          modeControl={
            <SessionModePicker
              mode="chat"
              disabled={false}
              description="Mode does not change permissions."
              onChange={vi.fn()}
            />
          }
        />,
      );
      const control = screen.getByRole("button", { name: "Session mode" });
      expect(control.closest(".agent-dock-composer")).toBeTruthy();
      expect(
        control.compareDocumentPosition(
          screen.getByRole("button", { name: "Model" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(container.querySelectorAll(".agent-mode-trigger")).toHaveLength(1);
    },
  );

  it.each([true, false])(
    "shows an attachment button only if the plus menu does not own it (unified=%s)",
    (handlesAttachments) => {
      render(
        <AgentComposer
          {...props}
          modeControl={<span>Backend</span>}
          media={{
            items: [],
            parts: [],
            error: null,
            ready: true,
            add: vi.fn(),
            remove: vi.fn(),
            retry: vi.fn(),
            clear: vi.fn(),
            restore: vi.fn(),
          }}
          commands={{
            inputRef: { current: null },
            onInput: vi.fn(),
            onKeyDown: () => false,
            header: null,
            trigger: <button>Add actions</button>,
            handlesAttachments,
            open: false,
            listId: "commands",
          }}
        />,
      );
      expect(
        screen.getByRole("button", { name: "Add actions" }),
      ).toBeInTheDocument();
      const attachment = screen.queryByRole("button", {
        name: "添加附件 / Attach files",
      });
      if (handlesAttachments) expect(attachment).not.toBeInTheDocument();
      else expect(attachment).toBeInTheDocument();
    },
  );

  it("does not add session controls to other shared composer consumers", () => {
    render(<AgentComposer {...props} />);
    expect(
      screen.queryByRole("button", { name: "Session mode" }),
    ).not.toBeInTheDocument();
  });

  it("supports keyboard selection and returns focus to the trigger", async () => {
    const onChange = vi.fn(),
      user = userEvent.setup();
    render(
      <SessionModePicker
        mode="chat"
        disabled={false}
        description="Mode does not change permissions."
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Session mode" });
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard(" ");
    const listbox = await screen.findByRole("listbox", { name: "Session mode" });
    expect(listbox).toHaveFocus();
    await waitFor(() => expect(listbox).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: /^Chat\b/ }).id));
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(listbox).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: /^Goal\b/ }).id));
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("goal");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("cannot open the picker when the existing safety guard disables switching", async () => {
    const onChange = vi.fn();
    render(
      <SessionModePicker
        mode="goal"
        disabled
        description="Resolve the pending request first."
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Session mode" });
    expect(trigger).toBeDisabled();
    await userEvent.click(trigger);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("composer primary action surface", () => {
  it("uses one native button for send, without the glass wrapper", async () => {
    const onSubmit = vi.fn();
    const { container } = render(
      <div className="agent-session-controls">
        <AgentComposer {...props} content="Ready to send" onSubmit={onSubmit} modeControl={<span>Chat</span>} />
      </div>,
    );
    const send = screen.getByRole("button", { name: "agentSend" });
    expect(send).toHaveClass("agent-dock-composer-action");
    expect(send).toHaveClass("agent-dock-composer-send");
    expect(send.closest(".glass-button-surface, .liquid-glass-surface")).toBeNull();
    expect(container.querySelectorAll(".agent-dock-composer-actions > .agent-dock-composer-action")).toHaveLength(1);
    await userEvent.click(send);
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("keeps stop and resume behavior without adding another surrounding surface", async () => {
    const onStop = vi.fn();
    const onResume = vi.fn();
    const view = render(
      <AgentComposer {...props} isGenerating onStop={onStop} />,
    );
    const stop = screen.getByRole("button", { name: "agentStop" });
    expect(stop.closest(".glass-button-surface, .liquid-glass-surface")).toBeNull();
    expect(stop).toHaveClass("agent-dock-composer-action");
    await userEvent.click(stop);
    expect(onStop).toHaveBeenCalledOnce();
    view.rerender(<AgentComposer {...props} isResumable onResume={onResume} />);
    const resume = screen.getByRole("button", { name: "sessionResume" });
    expect(resume.closest(".glass-button-surface, .liquid-glass-surface")).toBeNull();
    await userEvent.click(resume);
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("keeps stop immediately available while a submission is pending", async () => {
    const onStop = vi.fn();
    render(<AgentComposer {...props} isGenerating submitting onStop={onStop} />);
    const stop = screen.getByRole("button", { name: "agentStop" });
    expect(stop).toBeEnabled();
    expect(stop).not.toHaveAttribute("aria-busy", "true");
    expect(stop.querySelector(".lucide-square")).not.toBeNull();
    await userEvent.click(stop);
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("keeps disabled send disabled with a single button", () => {
    render(<AgentComposer {...props} content=" " />);
    const send = screen.getByRole("button", { name: "agentSend" });
    expect(send).toBeDisabled();
    expect(send).toHaveClass("agent-dock-composer-action");
    expect(send.closest(".glass-button-surface")).toBeNull();
  });

  it("offers the super workflow next to chat and goal", async () => {
    const onChange = vi.fn();
    render(
      <SessionModePicker
        mode="chat"
        disabled={false}
        description=""
        onChange={onChange}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Session mode" }));
    expect(await screen.findByRole("option", { name: /Super/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Super/ }).querySelector(".lucide-zap"))
      .toBeTruthy();
    await userEvent.click(screen.getByRole("option", { name: /Super/ }));
    expect(onChange).toHaveBeenCalledWith("super");
  });

  it("uses the lightning mark for the selected Super mode", () => {
    render(<SessionModePicker mode="super" disabled={false} description="" onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Session mode" }).querySelector(".lucide-zap"))
      .toHaveAttribute("aria-hidden", "true");
  });
});
