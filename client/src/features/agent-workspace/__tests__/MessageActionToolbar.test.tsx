import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MessageActionToolbar } from "../MessageActionToolbar";
import { useShellStore } from "../../../shared/state/shellStore";
import { copyTextToClipboard } from "../../../adapters/electron/clipboard";
vi.mock("../../../adapters/electron/clipboard", () => ({ copyTextToClipboard: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  useShellStore.setState((s) => ({
    preferences: { ...s.preferences, locale: "en" },
  }));
});
describe("message action toolbar", () => {
  it("copies exact Markdown including fenced code and announces success", async () => {
    vi.mocked(copyTextToClipboard).mockResolvedValue(true);
    const text = "Answer\n\n```ts\nconst x = 1;\n```";
    render(<MessageActionToolbar role="assistant" text={text} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(copyTextToClipboard).toHaveBeenCalledWith(text));
    expect(
      await screen.findByRole("button", { name: "Copied" }),
    ).toBeInTheDocument();
  });
  it("reports clipboard failures without showing a success state", async () => {
    vi.mocked(copyTextToClipboard).mockResolvedValue(false);
    render(<MessageActionToolbar role="user" text="hello" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(
      await screen.findByText("Copy failed. Select the text manually."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Copied" }),
    ).not.toBeInTheDocument();
  });
  it("keeps only copy and the completion stamp on an assistant reply", () => {
    render(
      <MessageActionToolbar
        role="assistant"
        text="reply"
        timestamp="2020-03-04T05:06:07.000Z"
      />,
    );
    const toolbar = screen.getByRole("toolbar", { name: "Message actions" });
    expect(
      within(toolbar).getAllByRole("button").map((item) => item.getAttribute("aria-label")),
    ).toEqual(["Copy"]);
    
    expect(
      within(toolbar).queryAllByRole("button", { name: /fork|rewind|roll|分叉|回滚/i }),
    ).toHaveLength(0);
    expect(within(toolbar).queryAllByRole("menuitem")).toHaveLength(0);
    expect(toolbar.querySelector("time")).not.toBeNull();
  });
  it("disables an unavailable copy instead of hiding it", () => {
    render(<MessageActionToolbar role="assistant" text="" />);
    expect(screen.getByRole("button", { name: "Copy" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
  it("shows exactly the actions appropriate for each role", () => {
    const onEdit = vi.fn();
    render(<MessageActionToolbar role="user" text="hello" onEdit={onEdit} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
    expect(onEdit).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: /fork|rewind|roll|分叉|回滚/i }),
    ).not.toBeInTheDocument();
  });
  it("keeps editing disabled while a message action is in progress", () => {
    const onEdit = vi.fn();
    render(
      <MessageActionToolbar role="user" text="hello" busy onEdit={onEdit} />,
    );
    const edit = screen.getByRole("button", { name: "Edit message" });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(edit);
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Copy" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
