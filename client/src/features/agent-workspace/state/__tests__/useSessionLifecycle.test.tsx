
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSessionLifecycle } from "../useSessionLifecycle";
import type { SessionLifecycleSnapshot } from "../sessionLifecycle";

const snapshot = (
  overrides: Partial<SessionLifecycleSnapshot> = {},
): SessionLifecycleSnapshot => ({
  activeTurn: true,
  stepId: "step-1",
  hasReplyText: false,
  hasToolCall: false,
  ...overrides,
});

function setup(initial: SessionLifecycleSnapshot, scope = "p1:s1") {
  const onTransition = vi.fn();
  const hook = renderHook(
    ({ activity, scope: current }: { activity: SessionLifecycleSnapshot; scope: string }) =>
      useSessionLifecycle(current, activity, onTransition),
    { initialProps: { activity: initial, scope } },
  );
  return { onTransition, ...hook };
}


const commit = (result: { current: { flush(): void } }) =>
  act(() => result.current.flush());

it("never reports the snapshot the feature mounted on", () => {
  const { onTransition, result } = setup(snapshot({ hasReplyText: true }));
  commit(result);
  expect(onTransition).not.toHaveBeenCalled();
  expect(result.current.phase).toBe("replying");
});

it("reports each lifecycle transition exactly once", () => {
  const { onTransition, result, rerender } = setup(snapshot());
  commit(result);

  rerender({ activity: snapshot({ hasReplyText: true }), scope: "p1:s1" });
  commit(result);
  expect(onTransition).toHaveBeenLastCalledWith("reply_started");
  expect(result.current.phase).toBe("replying");

  rerender({
    activity: snapshot({ hasReplyText: true, hasToolCall: true }),
    scope: "p1:s1",
  });
  commit(result);
  expect(onTransition).toHaveBeenLastCalledWith("reply_cancelled");
  expect(result.current.phase).toBe("working");

  rerender({ activity: snapshot({ activeTurn: false }), scope: "p1:s1" });
  commit(result);
  expect(onTransition).toHaveBeenLastCalledWith("turn_settled");
  expect(result.current.phase).toBe("settled");
  expect(onTransition).toHaveBeenCalledTimes(3);
});

it("derives the phase during render and only reports it from the commit phase", () => {
  const { onTransition, result, rerender } = setup(snapshot());
  rerender({ activity: snapshot({ hasReplyText: true }), scope: "p1:s1" });

  
  expect(result.current.phase).toBe("replying");
  expect(onTransition).not.toHaveBeenCalled();

  commit(result);
  expect(onTransition).toHaveBeenCalledTimes(1);
  expect(onTransition).toHaveBeenLastCalledWith("reply_started");
});

it("drops the previous scope instead of reporting a cross-session transition", () => {
  const { onTransition, result, rerender } = setup(
    snapshot({ hasReplyText: true }),
  );

  rerender({ activity: snapshot({ activeTurn: false }), scope: "p1:s2" });
  commit(result);

  expect(onTransition).not.toHaveBeenCalled();
  expect(result.current.phase).toBe("idle");
});

it("keeps the settled phase while later snapshots stay idle", () => {
  const { onTransition, result, rerender } = setup(snapshot());
  commit(result);
  rerender({ activity: snapshot({ activeTurn: false }), scope: "p1:s1" });
  commit(result);
  expect(result.current.phase).toBe("settled");

  rerender({ activity: snapshot({ activeTurn: false }), scope: "p1:s1" });
  commit(result);
  expect(result.current.phase).toBe("settled");
  expect(onTransition).toHaveBeenCalledTimes(1);
});

it("reports a transition once even when the commit phase flushes twice", () => {
  const { onTransition, result, rerender } = setup(snapshot());
  commit(result);
  rerender({ activity: snapshot({ hasReplyText: true }), scope: "p1:s1" });

  act(() => {
    result.current.flush();
    result.current.flush();
  });

  expect(onTransition).toHaveBeenCalledTimes(1);
});
