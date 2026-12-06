
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentMessageBody } from "../ChatStream";
import { FLOW_FOLD_LIMIT, FoldableText, foldText } from "../flow-fold";

afterEach(cleanup);

const shown = (container: HTMLElement) => container.querySelector(".flow-fold-text")?.textContent;

describe("foldText", () => {
  it("leaves text of exactly 200 characters alone", () => {
    const text = "字".repeat(FLOW_FOLD_LIMIT);
    expect(foldText(text)).toEqual({ folded: false, head: text });
  });

  it("counts emoji as one character and never cuts one in half", () => {
    const family = "👨‍👩‍👧";
    const text = `${"a".repeat(199)}${family}${"b".repeat(5)}`;
    const out = foldText(text);
    expect(out.folded).toBe(true);
    expect(out.head).toBe(`${"a".repeat(199)}${family}…`);
    
    expect(foldText("😀".repeat(200)).folded).toBe(false);
  });

  it("closes a code fence the cut left open for Markdown", () => {
    const text = `\`\`\`ts\n${"x".repeat(300)}\n\`\`\``;
    const out = foldText(text, FLOW_FOLD_LIMIT, true);
    expect(out.head.endsWith("\n```")).toBe(true);
    expect(foldText(text).head.endsWith("```")).toBe(false);
  });
});

describe("FoldableText", () => {
  it("shows the first 200 characters of a 201-character text, expands, then collapses", () => {
    const text = `${"字".repeat(200)}尾`;
    const { container } = render(<FoldableText text={text} />);
    expect(shown(container)).toBe(`${"字".repeat(200)}…`);
    const toggle = screen.getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(shown(container)).toBe(text);
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(screen.getByRole("button"));
    expect(shown(container)).toBe(`${"字".repeat(200)}…`);
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
  });

  it("renders exactly 200 characters in full without a control", () => {
    const text = "字".repeat(200);
    const { container } = render(<FoldableText text={text} />);
    expect(shown(container)).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("agent bubble", () => {
  it("shows a long reply whole, with no fold control", () => {
    const text = `${"回".repeat(200)}复`;
    const { container } = render(<AgentMessageBody text={text} />);
    expect(container.textContent).toContain(text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reads a legacy full-content post in the original bubble without a control", () => {
    const preview = "旧预览…（全文见下方卡片）";
    const body = `${"正".repeat(205)}\n\n**完整结论**`;
    const { container } = render(<AgentMessageBody text={preview} detail={{ title: "完整内容", body }} />);
    const bubble = container.querySelector<HTMLElement>(".flow-bubble-reply")!;
    expect(bubble).toHaveTextContent("完整结论");
    expect(bubble).not.toHaveTextContent(/旧预览|全文见下方卡片/);
    expect(within(bubble).queryByRole("button")).toBeNull();
    expect(container.querySelectorAll(".flow-bubble")).toHaveLength(1);
  });

  it("keeps a titled supplement under the answer it belongs to", () => {
    const { container } = render(<AgentMessageBody text="已核对" detail={{ title: "核对清单", body: "- 第一项" }} />);
    const bubble = container.querySelector<HTMLElement>(".flow-bubble-reply")!;
    expect(bubble).toHaveTextContent("已核对");
    expect(bubble).toHaveTextContent("核对清单");
    expect(within(bubble).getByRole("listitem")).toHaveTextContent("第一项");
    expect(within(bubble).queryByRole("button")).toBeNull();
  });

  it("shows a short reply without a control", () => {
    render(<AgentMessageBody text="改好了" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
