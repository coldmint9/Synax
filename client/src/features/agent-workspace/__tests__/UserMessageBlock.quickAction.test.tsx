import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { UserMessageBlock } from "../UserMessageBlock";
import { useShellStore } from "../../../shared/state/shellStore";

vi.mock("../SessionHistoryContext", () => ({
  useSessionHistory: () => ({
    reason: null,
    busy: false,
    editReason: () => null,
    edit: vi.fn(),
  }),
}));

beforeEach(() => {
  useShellStore.setState((state) => ({
    preferences: {
      ...state.preferences,
      locale: "en",
      userMessageFontWeight: 450,
    },
  }));
});

const typed = "/tmp/session.jsonl\n\nWhy does this conversation take so much room?";
const procedure = "# Visual explainer (procedure)\n\nThis procedure travels as a text attachment.";

const contentParts = [
  { type: "text" as const, text: typed },
  {
    type: "text" as const,
    text: procedure,
    attachmentName: "Visual explainer.md",
    quickActionId: "visual-explainer",
  },
];

describe("a shortcut's procedure on a sent message", () => {
  it("renders one chip with the action's own title instead of a file card", () => {
    const { container } = render(
      <UserMessageBlock content={`${typed}\n${procedure}`} contentParts={contentParts} />,
    );

    expect(container.querySelector(".session-user-message")).toHaveTextContent(
      "Why does this conversation take so much room?",
    );
    expect(screen.getByText("Visual explainer")).toBeInTheDocument();
    
    expect(container.querySelector(".quick-action-attachment")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /View original text/ })).toBeNull();
    expect(container.textContent).not.toContain("chars");
  });

  it("resolves procedures stored before the part carried an action id", () => {
    const { container } = render(
      <UserMessageBlock
        content={typed}
        contentParts={[
          { type: "text", text: typed },
          { type: "text", text: procedure, attachmentName: "Visual explainer.md" },
        ]}
      />,
    );

    expect(screen.getByText("Visual explainer")).toBeInTheDocument();
    expect(container.querySelector(".quick-action-attachment")).not.toBeNull();
  });

  it("keeps real text attachments as cards", () => {
    render(
      <UserMessageBlock
        content={typed}
        contentParts={[
          { type: "text", text: typed },
          { type: "text", text: "notes", attachmentName: "notes.md" },
        ]}
      />,
    );

    expect(screen.getByRole("button", { name: /View original text: notes.md/ })).toBeInTheDocument();
  });
});
