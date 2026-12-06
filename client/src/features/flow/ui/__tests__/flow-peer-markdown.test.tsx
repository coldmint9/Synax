import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { useFlowStore } from "../../data/flow-store";
import { PeerLine, peerSummary } from "../cards/MemberCards";
import { FlowActionsContext, type FlowActions } from "../flow-actions";

const MARKDOWN = "## 标题\n\n- **粗体** 与 `代码`";

function actions(): FlowActions {
  return {
    channelId: "c1",
    cardAction: vi.fn(async () => {}),
    control: vi.fn(async () => {}),
    openThread: vi.fn(),
    replyTo: vi.fn(),
  };
}

function renderPeer(text: string) {
  return render(
    <FlowActionsContext.Provider value={actions()}>
      <PeerLine from="yan" peer={{ kind: "request", to: "you" }} text={text} />
    </FlowActionsContext.Provider>,
  );
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("peer line Markdown (design 2026-11-13 §9)", () => {
  it("renders the expanded peer body as Markdown inside the peer row", () => {
    const { container } = renderPeer(MARKDOWN);
    const body = container.querySelector(".flow-peer-full");
    expect(body).toBeTruthy();
    expect(body!.className).toContain("feed-prose flow-md flow-peer-full");
    expect(body!.querySelector("h2")?.textContent).toBe("标题");
    expect(body!.querySelector("strong")?.textContent).toBe("粗体");
    expect(body!.querySelector("code")?.textContent).toBe("代码");
    expect(body!.textContent).not.toContain("**");
    expect(body!.textContent).not.toContain("`");
  });

  it("clips the summary to one plain-text line without Markdown syntax", () => {
    const { container } = renderPeer(MARKDOWN);
    const line = container.querySelector(".flow-peer .txt");
    expect(line).toBeTruthy();
    expect(line!.textContent).toBe("标题 粗体 与 代码");
    expect(line!.textContent).not.toContain("**");
    expect(line!.textContent).not.toContain("`");
    expect(line!.textContent).not.toContain("\n");
    expect(line!.textContent!.startsWith("##")).toBe(false);
  });

  it("labels the collapsed summary with the same flattened text", () => {
    const { container } = renderPeer(MARKDOWN);
    const label = container.querySelector(".flow-peer > summary")!.getAttribute("aria-label")!;
    expect(label).toContain("标题 粗体 与 代码");
    expect(label).not.toContain("**");
    expect(label).not.toContain("`");
    expect(label).not.toContain("\n");
  });

  it("keeps the words of a link and leaves single underscores in identifiers alone", () => {
    const { container } = renderPeer("看 [发布文档](https://example.com/x) 里的 session_id 步骤");
    expect(container.querySelector(".flow-peer .txt")!.textContent).toBe(
      "看 发布文档 里的 session_id 步骤",
    );
  });

  it("passes plain text through unchanged", () => {
    expect(peerSummary("回归要跑哪几个？")).toBe("回归要跑哪几个？");
  });

  it("keeps a literal asterisk such as 总计 3*4 行 in the summary", () => {
    const { container } = renderPeer("总计 3*4 行");
    expect(peerSummary("总计 3*4 行")).toBe("总计 3*4 行");
    expect(container.querySelector(".flow-peer .txt")!.textContent).toBe("总计 3*4 行");
  });

  it("still unwraps a bold run to its words", () => {
    expect(peerSummary("**重点**")).toBe("重点");
  });

  it("trims a stray trailing marker so the summary does not end with an asterisk", () => {
    const summary = peerSummary("先看发布记录 **");
    expect(summary).toBe("先看发布记录");
    expect(summary.endsWith("*")).toBe(false);
  });

  it("leaves an underscore identifier such as session_id alone", () => {
    expect(peerSummary("检查 session_id 字段")).toBe("检查 session_id 字段");
  });
});
