import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("../../infrastructure/runtime/parent-channel.js", () => ({
  postParentMessage: mocks.post,
}));

import { runtimeBus } from "./runtime-bus.js";
import {
  RUNTIME_ACTIVITY_MESSAGE,
  RuntimeActivityObserver,
} from "./runtime-activity-observer.js";

const changed = (status: string, sessionId = "s1") =>
  runtimeBus.emit({ type: "session_changed", sessionId, patch: { status } });
const published = () =>
  mocks.post.mock.calls.map(
    ([message]) => (message as { payload: { running: number } }).payload.running,
  );

let observer: RuntimeActivityObserver;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockReturnValue(true);
  observer = new RuntimeActivityObserver();
  observer.start();
  
  mocks.post.mockClear();
});
afterEach(() => observer.stop());

it("reports an idle baseline when the runtime starts", () => {
  const fresh = new RuntimeActivityObserver();
  fresh.start();
  expect(mocks.post).toHaveBeenLastCalledWith({
    type: RUNTIME_ACTIVITY_MESSAGE,
    payload: { running: 0 },
  });
  fresh.stop();
});

it("reports one running session and releases it when the run settles", () => {
  changed("running");
  expect(mocks.post).toHaveBeenLastCalledWith({
    type: RUNTIME_ACTIVITY_MESSAGE,
    payload: { running: 1 },
  });

  changed("completed");
  expect(published()).toEqual([1, 0]);
});

it("publishes only when the running count changes", () => {
  changed("running", "s1");
  changed("running", "s1");
  changed("running", "s2");
  changed("pending", "s3");
  expect(published()).toEqual([1, 2]);

  changed("waiting_permission", "s1");
  expect(published()).toEqual([1, 2, 1]);
});

it("ignores transitions that never execute a run", () => {
  changed("queued");
  changed("waiting_input");
  changed("completed");
  expect(mocks.post).not.toHaveBeenCalled();
});

it("releases a running session that is deleted", () => {
  changed("running");
  runtimeBus.emit({ type: "session_deleted", sessionId: "s1" });
  expect(published()).toEqual([1, 0]);
});

it("stops reporting once shutdown begins", () => {
  changed("running");
  observer.stop();
  changed("completed");
  expect(published()).toEqual([1]);
});
