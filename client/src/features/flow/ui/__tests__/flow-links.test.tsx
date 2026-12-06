







import { fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";

vi.mock("../../../../shared/lib/external-browser", () => ({
  openExternalUrl: vi.fn(async () => {}),
}));

import { openExternalUrl } from "../../../../shared/lib/external-browser";
import { AgentMessageBody } from "../ChatStream";
import { ResultBody } from "../cards/ResultBody";

const FILE = "client/src/features/agent-workspace/SessionComposer.tsx";
const FILE_LINK = `[SessionComposer.tsx:1252-1264](${FILE}#L1252-L1264)`;
const EXTERNAL = "https://example.com/spec";


const address = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

beforeEach(() => {
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
  vi.mocked(openExternalUrl).mockClear();
});

describe("回复里的文件索引", () => {
  it("渲染成不可跳转的文件 chip：没有锚点，点击也不改窗口地址", () => {
    const { container } = render(<AgentMessageBody text={`改完了 ${FILE_LINK}`} />);
    expect(container.querySelectorAll("a")).toHaveLength(0);

    const chip = container.querySelector<HTMLElement>("[data-flow-file-link]");
    expect(chip).not.toBeNull();
    expect(chip?.tagName).toBe("SPAN");
    expect(chip?.getAttribute("data-flow-file-link")).toBe(FILE);
    expect(chip?.title).toBe(`${FILE}:1252`);
    
    expect(chip?.textContent).toBe("SessionComposer.tsx:1252-1264");
    expect(chip?.querySelector("[data-file-type-icon]")).not.toBeNull();

    const before = address();
    fireEvent.click(chip as HTMLElement);
    expect(address()).toBe(before);
    expect(openExternalUrl).not.toHaveBeenCalled();
  });

  it("结果卡片正文守同一条规则", () => {
    const { container } = render(<ResultBody body={`改了 ${FILE_LINK}`} />);
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(container.querySelector<HTMLElement>("[data-flow-file-link]")?.title).toBe(`${FILE}:1252`);
  });
});

describe("回复里的外链", () => {
  it("点击交给系统浏览器，并且拦掉了窗口内导航", () => {
    const { container } = render(<AgentMessageBody text={`看 [需求文档](${EXTERNAL})`} />);
    const link = container.querySelector("a");
    expect(link).not.toBeNull();

    const before = address();
    
    expect(fireEvent.click(link as HTMLElement)).toBe(false);
    expect(openExternalUrl).toHaveBeenCalledWith(EXTERNAL);
    expect(address()).toBe(before);
  });
});

describe("回复里无法解析的目标", () => {
  it("只保留文字，不留可导航的链接", () => {
    const { container } = render(<AgentMessageBody text={"见 [说明](file:///tmp/a.ts)"} />);
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(container.textContent).toContain("说明");

    const before = address();
    fireEvent.click(container.querySelector("span.flow-dead-link") as HTMLElement);
    expect(address()).toBe(before);
  });
});
