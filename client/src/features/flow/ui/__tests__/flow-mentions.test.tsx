import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMember } from "../../data/flow-types";
import { Composer } from "../Composer";
import { MentionEditor } from "../MentionEditor";
import { mentionOptions, mentionQueryAt } from "../mention-query";

vi.mock("../../../../adapters/transport/runtimeMedia", () => ({
  runtimeMedia: { upload: vi.fn() },
}));

const members: FlowMember[] = [
  { agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 },
  { agentId: "a2", name: "老砚", role: "后端", hue: 20, joinedSeq: 1 },
];





function typeInto(editor: HTMLElement, value: string) {
  const doc = editor.ownerDocument;
  const node = doc.createTextNode(value);
  editor.appendChild(node);
  const range = doc.createRange();
  range.setStart(node, value.length);
  range.collapse(true);
  const selection = doc.defaultView!.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.input(editor);
}

function mount(props: Partial<Parameters<typeof MentionEditor>[0]> = {}) {
  const onChange = vi.fn();
  const onSubmit = vi.fn();
  const onCancelReply = vi.fn();
  const view = render(
    <MentionEditor
      members={members}
      placeholder="说一件要办的事"
      label="消息"
      onChange={onChange}
      onSubmit={onSubmit}
      onCancelReply={onCancelReply}
      {...props}
    />,
  );
  return { ...view, editor: screen.getByRole("textbox"), onChange, onSubmit, onCancelReply };
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("mention query", () => {
  it("only opens at a word start and closes once the token ends", () => {
    expect(mentionQueryAt("@")).toEqual({ query: "", start: 0 });
    expect(mentionQueryAt("请 @阿")).toEqual({ query: "阿", start: 2 });
    expect(mentionQueryAt("请 @阿 ")).toBeNull();
    expect(mentionQueryAt("me@example.com")).toBeNull();
  });

  it("filters the room by name or role and keeps 所有人 first when it matches", () => {
    expect(mentionOptions({ members, query: "", everyoneLabel: "所有人" }).map((o) => o.kind)).toEqual([
      "everyone",
      "member",
      "member",
    ]);
    expect(mentionOptions({ members, query: "老", everyoneLabel: "所有人" })).toEqual([
      { kind: "member", agentId: "a2", name: "老砚", role: "后端" },
    ]);
    expect(mentionOptions({ members, query: "后端", everyoneLabel: "所有人" }).map((o) => o.kind)).toEqual(["member"]);
  });
});

describe("inline mentions", () => {
  it("opens the panel on @ and lists the room", () => {
    const { editor } = mount();
    typeInto(editor, "看下 @");
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByRole("listbox", { name: "提及成员" })).toBeTruthy();
  });

  it("picks with the arrow keys and inlines a pill where @ was typed", () => {
    const { editor, onChange } = mount();
    typeInto(editor, "请 @");
    fireEvent.keyDown(editor, { key: "ArrowDown" });

    const options = screen.getAllByRole("option");
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(editor, { key: "Enter" });

    const pill = editor.querySelector(".flow-mt");
    expect(pill?.textContent).toBe("@阿澈");
    expect(pill?.getAttribute("contenteditable")).toBe("false");
    expect(editor.textContent).toBe("请 @阿澈 ");
    expect(onChange).toHaveBeenLastCalledWith({ text: "请 @阿澈 ", mentionAgentIds: ["a1"] });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("wraps upwards to the last option", () => {
    const { editor, onChange } = mount();
    typeInto(editor, "@");
    fireEvent.keyDown(editor, { key: "ArrowUp" });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editor.querySelector(".flow-mt")?.textContent).toBe("@老砚");
    expect(onChange).toHaveBeenLastCalledWith({ text: "@老砚 ", mentionAgentIds: ["a2"] });
  });

  it("picks 所有人, the first option, with a plain Enter", () => {
    const { editor, onChange } = mount();
    typeInto(editor, "@");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editor.querySelector(".flow-mt")?.textContent).toBe("@所有人");
    expect(onChange).toHaveBeenLastCalledWith({ text: "@所有人 ", mentionAgentIds: ["a1", "a2"] });
  });

  it("stays closed in a room without members", () => {
    const { editor } = mount({ members: [] });
    typeInto(editor, "@");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("filters as the name is typed", () => {
    const { editor, onChange } = mount();
    typeInto(editor, "@老");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(editor.querySelector(".flow-mt")?.textContent).toBe("@老砚");
    expect(onChange).toHaveBeenLastCalledWith({ text: "@老砚 ", mentionAgentIds: ["a2"] });
  });

  it("closes on Escape without picking anything", () => {
    const { editor, onChange } = mount();
    typeInto(editor, "@");
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(editor.querySelector(".flow-mt")).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith({ text: "@", mentionAgentIds: [] });
  });

  it("drops the mention when its pill is deleted", () => {
    const { editor, onChange } = mount();
    typeInto(editor, "@");
    fireEvent.keyDown(editor, { key: "ArrowDown" });
    fireEvent.keyDown(editor, { key: "Enter" });
    editor.querySelector(".flow-mt")!.remove();
    fireEvent.input(editor);
    expect(onChange).toHaveBeenLastCalledWith({ text: " ", mentionAgentIds: [] });
  });

  it("keeps Shift+Enter as a line break and sends on plain Enter", () => {
    const { editor, onChange, onSubmit } = mount();
    typeInto(editor, "第一行");
    fireEvent.keyDown(editor, { key: "Enter", shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onChange.mock.lastCall?.[0]).toEqual({ text: "第一行\n", mentionAgentIds: [] });

    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("composer mention pills", () => {
  it.each(["group", "direct"] as const)("sends a picked member from the %s mention menu", (kind) => {
    useFlowStore.setState({
      directory: members.map((member) => ({ member, channels: [] })),
      channels: {
        c1: {
          channelId: "c1",
          channel: { id: "c1", projectId: "p1", kind, name: "主线", memberCap: 5, headSeq: 0, createdAt: "" },
          members: kind === "direct" ? [members[1]!] : members,
          people: { a1: members[0]!, a2: members[1]! },
          window: [],
          lastSeq: 0,
          hasMore: false,
          historyCursor: 0,
          tailTrimmed: false,
          cards: {},
          threads: {},
          receipts: {},
          delivered: {},
          clientIds: {},
          liveCards: {},
          typing: {},
          busy: {},
          readSeq: 0,
        },
      },
    });
    const onSend = vi.fn();
    render(<Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={onSend} />);
    const editor = screen.getByRole("textbox");

    typeInto(editor, "@");
    fireEvent.keyDown(editor, { key: "ArrowDown" });
    fireEvent.keyDown(editor, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    expect(onSend).toHaveBeenCalledWith("@阿澈", undefined, { mentionAgentIds: ["a1"] }, undefined);
    
    expect(screen.getByRole("textbox").querySelector(".flow-mt")).toBeNull();
  });
});
