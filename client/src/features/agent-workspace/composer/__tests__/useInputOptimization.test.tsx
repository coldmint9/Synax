import { act, render } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useInputOptimization } from "../useInputOptimization";
const mocks = vi.hoisted(() => ({ optimize: vi.fn() }));
it("keeps the draft until the final validated rewrite is available", async () => {
  let complete!: (value: { text: string; status: string }) => void;
  mocks.optimize.mockImplementation(() => {
    return new Promise((resolve) => { complete = resolve; });
  });
  const { result } = setup();
  act(() => { void result.current.optimize(); });
  expect(result.current.pending).toBe(true);
  expect(result.current.content).toBe("原始需求");
  await act(async () => complete({ text: "请帮我整理需求。", status: "optimized" }));
  expect(result.current.content).toBe("请帮我整理需求。");
  expect(result.current.pending).toBe(false);
  expect(result.current.canUndo).toBe(true);
});
vi.mock("../../../../adapters/transport/inputOptimization", () => ({
  optimizeInput: mocks.optimize,
}));
vi.mock("../../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "zh" }),
}));
type HarnessResult = ReturnType<typeof useInputOptimization> & {
  content: string;
  setContent: (text: string) => void;
};

function setup() {
  const latest = { current: null as HarnessResult | null };
  function Harness({ scope }: { scope: string }) {
    const [content, setContent] = useState("原始需求");
    const api = useInputOptimization({
      scope,
      content,
      onContentChange: setContent,
      projectId: "p1",
      model: "p/current",
      backendId: "native",
    });
    const dispose = api.dispose;
    const teardown = useCallback(
      (node: HTMLDivElement | null) => {
        if (!node) return undefined;
        return () => dispose();
      },
      [dispose],
    );
    latest.current = { content, setContent, ...api };
    
    
    return (
      <>
        <div ref={teardown} />
        <div
          ref={(node) => {
            if (node) api.sync();
          }}
        />
      </>
    );
  }
  const view = render(<Harness scope="s1" />);
  return {
    result: latest as { current: HarnessResult },
    rerender: ({ scope }: { scope: string }) => view.rerender(<Harness scope={scope} />),
    unmount: () => view.unmount(),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(() => vi.restoreAllMocks());

it.each([
  { status: "unchanged", notice: "无需修改" },
  { status: "optimized", notice: "无需修改" },
  { status: undefined, notice: "无需修改" },
])("shows $status without creating an undo for identical content", async ({ status, notice }) => {
  mocks.optimize.mockResolvedValue({ text: "原始需求", status });
  const { result } = setup();
  await act(async () => { await result.current.optimize(); });
  expect(result.current.content).toBe("原始需求");
  expect(result.current.notice).toContain(notice);
  expect(result.current.canUndo).toBe(false);
  expect(result.current.pending).toBe(false);
  expect(result.current.error).toBeNull();
});

it("does not apply a rewrite the server reports as unchanged", async () => {
  mocks.optimize.mockResolvedValue({ text: "不应覆盖草稿", status: "unchanged" });
  const { result } = setup();
  await act(async () => { await result.current.optimize(); });
  expect(result.current.content).toBe("原始需求");
  expect(result.current.canUndo).toBe(false);
});

it("retains the last real undo after an unchanged result", async () => {
  mocks.optimize.mockResolvedValueOnce({ text: "优化后的需求", status: "optimized" })
    .mockResolvedValueOnce({ text: "优化后的需求", status: "unchanged" });
  const { result } = setup();
  await act(async () => { await result.current.optimize(); });
  await act(async () => { await result.current.optimize(); });
  expect(result.current.canUndo).toBe(true);
  act(() => result.current.undo());
  expect(result.current.content).toBe("原始需求");
});

it("does not apply a late result after the shared request deadline", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  let resolve!: (value: { text: string }) => void;
  mocks.optimize.mockReturnValue(new Promise((r) => { resolve = r; }));
  const { result } = setup();
  act(() => { void result.current.optimize(); });
  deadline.abort(new DOMException("deadline exceeded", "TimeoutError"));
  await act(async () => resolve({ text: "过期的优化" }));
  expect(result.current.content).toBe("原始需求");
  expect(result.current.error).toContain("超时");
  expect(result.current.canUndo).toBe(false);
  expect(result.current.pending).toBe(false);
});
it("fills the draft without submitting and supports a one-step undo", async () => {
  mocks.optimize.mockResolvedValue({ text: "优化的需求" });
  const { result } = setup();
  await act(async () => {
    await result.current.optimize();
  });
  expect(result.current.content).toBe("优化的需求");
  expect(result.current.canUndo).toBe(true);
  expect(mocks.optimize.mock.calls[0][0]).toEqual({
    projectId: "p1",
    text: "原始需求",
    model: "p/current",
    backendId: "native",
  });
  act(() => result.current.undo());
  expect(result.current.content).toBe("原始需求");
  expect(result.current.canUndo).toBe(false);
});
it("locks synchronously against repeated clicks", async () => {
  let resolve!: (value: { text: string }) => void;
  mocks.optimize.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const { result } = setup();
  act(() => {
    void result.current.optimize();
    void result.current.optimize();
  });
  expect(mocks.optimize).toHaveBeenCalledTimes(1);
  expect(result.current.pending).toBe(true);
  await act(async () => resolve({ text: "优化" }));
  expect(result.current.pending).toBe(false);
});
it("retains edits even when an aborted provider later returns", async () => {
  let resolve!: (value: { text: string }) => void;
  mocks.optimize.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const { result } = setup();
  act(() => {
    void result.current.optimize();
  });
  const signal = mocks.optimize.mock.calls[0][1];
  act(() => result.current.setContent("新内容"));
  expect(signal.aborted).toBe(true);
  await act(async () => resolve({ text: "过期结果" }));
  expect(result.current.content).toBe("新内容");
  expect(result.current.canUndo).toBe(false);
});
it("invalidates undo after manual edits", async () => {
  mocks.optimize.mockResolvedValue({ text: "优化" });
  const { result } = setup();
  await act(async () => {
    await result.current.optimize();
  });
  act(() => result.current.setContent("手动修改"));
  expect(result.current.canUndo).toBe(false);
  act(() => result.current.undo());
  expect(result.current.content).toBe("手动修改");
});
it("does not write a result into another scope", async () => {
  let resolve!: (value: { text: string }) => void;
  mocks.optimize.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const { result, rerender } = setup();
  act(() => {
    void result.current.optimize();
  });
  rerender({ scope: "s2" });
  await act(async () => resolve({ text: "旧会话结果" }));
  expect(result.current.content).toBe("原始需求");
  expect(result.current.pending).toBe(false);
});
it("aborts on unmount", () => {
  mocks.optimize.mockReturnValue(new Promise(() => {}));
  const { result, unmount } = setup();
  act(() => {
    void result.current.optimize();
  });
  const signal = mocks.optimize.mock.calls[0][1];
  unmount();
  expect(signal.aborted).toBe(true);
});
it("preserves the original and exposes an error when generation fails", async () => {
  mocks.optimize.mockRejectedValue(new Error("模型不可用"));
  const { result } = setup();
  await act(async () => {
    await result.current.optimize();
  });
  expect(result.current.content).toBe("原始需求");
  expect(result.current.error).toBe("模型不可用");
  expect(result.current.pending).toBe(false);
});
it("skips empty drafts", async () => {
  const { result } = setup();
  act(() => result.current.setContent("  "));
  await act(async () => {
    await result.current.optimize();
  });
  expect(mocks.optimize).not.toHaveBeenCalled();
});

it("a cancelled request cannot clear a newer request's lock or show its error", async () => {
  let rejectOld!: (reason: Error) => void;
  let resolveNew!: (value: { text: string }) => void;
  mocks.optimize
    .mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectOld = reject;
      }),
    )
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveNew = resolve;
      }),
    );
  const { result } = setup();
  act(() => {
    void result.current.optimize();
  });
  act(() => result.current.setContent("新需求"));
  act(() => {
    void result.current.optimize();
  });
  await act(async () => rejectOld(new Error("过期错误")));
  expect(result.current.pending).toBe(true);
  expect(result.current.error).toBeNull();
  act(() => {
    void result.current.optimize();
  });
  expect(mocks.optimize).toHaveBeenCalledTimes(2);
  await act(async () => resolveNew({ text: "新需求整理" }));
  expect(result.current.content).toBe("新需求整理");
  act(() => result.current.undo());
  expect(result.current.content).toBe("新需求");
});
