import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyTextToClipboard } from "../../../adapters/electron/clipboard";
import { useSelectionAutoCopy } from "../useSelectionAutoCopy";

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));

vi.mock("../../../adapters/electron/clipboard", () => ({
  copyTextToClipboard: vi.fn(),
}));
vi.mock("../../../shared/state/notificationStore", () => ({
  useNotificationStore: { getState: () => ({ push: pushMock }) },
}));

const copyMock = vi.mocked(copyTextToClipboard);

function Harness({ message = "已复制到剪贴板" }: { message?: string }) {
  const scopeRef = useRef<HTMLDivElement>(null);
  useSelectionAutoCopy({ scopeRef, message });
  return (
    <div ref={scopeRef} data-testid="scope">
      <p>我会先查看工作区结构</p>
      <p>现在修改完成路径和导入语句</p>
    </div>
  );
}

const restores: Array<() => void> = [];

function stubSelection(node: Node, text: string) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = {
    anchorNode: node,
    focusNode: node,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => text,
  } as unknown as Selection;
  const saved = Object.getOwnPropertyDescriptor(window, "getSelection");
  Object.defineProperty(window, "getSelection", {
    configurable: true,
    writable: true,
    value: () => selection,
  });
  restores.push(() => {
    if (saved) Object.defineProperty(window, "getSelection", saved);
    else delete (window as unknown as Record<string, unknown>).getSelection;
  });
}


async function finishCopy() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function pressParagraph(index: number, text: string) {
  const scope = screen.getByTestId("scope");
  const paragraph = scope.querySelectorAll("p")[index];
  stubSelection(paragraph.firstChild!, text);
  fireEvent.mouseDown(scope);
}

async function selectParagraph(index: number, text: string) {
  await pressParagraph(index, text);
  fireEvent.mouseUp(screen.getByTestId("scope"));
  await finishCopy();
}

beforeEach(() => {
  vi.useFakeTimers();
  copyMock.mockReset();
  copyMock.mockResolvedValue(true);
  pushMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  while (restores.length) restores.pop()?.();
});

describe("useSelectionAutoCopy", () => {
  it("copies the finished selection and reports it through the notification bar", async () => {
    render(<Harness />);

    await selectParagraph(0, "我会先查看工作区结构");

    expect(copyMock).toHaveBeenCalledWith("我会先查看工作区结构");
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith({
      id: "selection-copy",
      type: "success",
      message: "已复制到剪贴板",
      duration: 2000,
      resurface: true,
    });
  });

  it("keeps copying but stops notifying inside the throttle window", async () => {
    render(<Harness />);

    await selectParagraph(0, "我会先查看工作区结构");
    act(() => {
      vi.advanceTimersByTime(600);
    });
    await selectParagraph(1, "现在修改完成路径和导入语句");

    expect(copyMock).toHaveBeenCalledTimes(2);
    expect(pushMock).toHaveBeenCalledTimes(1);
  });

  it("waits for the release instead of copying while the selection is dragged", async () => {
    render(<Harness />);

    await pressParagraph(0, "我会先查看工作区结构");
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(copyMock).not.toHaveBeenCalled();

    fireEvent.mouseUp(screen.getByTestId("scope"));
    await finishCopy();
    expect(copyMock).toHaveBeenCalledTimes(1);
    expect(copyMock).toHaveBeenCalledWith("我会先查看工作区结构");
  });

  it("still copies a keyboard selection once it settles", async () => {
    render(<Harness />);

    stubSelection(
      screen.getByTestId("scope").querySelector("p")!.firstChild!,
      "我会先查看工作区结构",
    );
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      vi.advanceTimersByTime(300);
    });
    await finishCopy();

    expect(copyMock).toHaveBeenCalledWith("我会先查看工作区结构");
    expect(pushMock).toHaveBeenCalledTimes(1);
  });

  it("notifies again once the throttle window has passed", async () => {
    render(<Harness />);

    await selectParagraph(0, "我会先查看工作区结构");
    act(() => {
      vi.advanceTimersByTime(1700);
    });
    await selectParagraph(1, "现在修改完成路径和导入语句");

    expect(pushMock).toHaveBeenCalledTimes(2);
    expect(pushMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "selection-copy", type: "success" }),
    );
  });

  it("stays silent for selections that are too short or outside the transcript", async () => {
    render(<Harness />);

    await selectParagraph(0, "我");
    expect(copyMock).not.toHaveBeenCalled();

    const outside = document.createElement("p");
    outside.textContent = "侧栏里的内容";
    document.body.appendChild(outside);
    stubSelection(outside.firstChild!, "侧栏里的内容");
    fireEvent.mouseUp(screen.getByTestId("scope"));
    await finishCopy();

    expect(copyMock).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
    outside.remove();
  });

  it("does not announce a copy that the clipboard rejected", async () => {
    copyMock.mockResolvedValue(false);
    render(<Harness />);

    await selectParagraph(0, "我会先查看工作区结构");

    expect(copyMock).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
  });
});
