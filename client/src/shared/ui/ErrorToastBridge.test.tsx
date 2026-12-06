import { render, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  markRuntimeResourcePendingRemoval,
  resetRuntimeResourceRegistryForTests,
} from "../lib/runtimeResourceRegistry";
import { useNotificationStore } from "../state/notificationStore";
import { ErrorToastBridge } from "./ErrorToastBridge";

beforeEach(() => {
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
  resetRuntimeResourceRegistryForTests();
});

it("promotes an opted-in region and leaves the source on screen", async () => {
  const retry = vi.fn();
  render(
    <>
      <ErrorToastBridge />
      <div data-testid="source" data-error-toast="toast" role="alert">
        <p>加载项目失败</p>
        <button type="button" onClick={retry}>重试</button>
      </div>
    </>,
  );

  await waitFor(() => {
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  const source = document.querySelector('[data-testid="source"]') as HTMLElement;
  
  expect(source.style.display).not.toBe("none");
  expect(source).not.toHaveAttribute("aria-hidden");
  expect(useNotificationStore.getState().notifications[0]).toMatchObject({
    type: "error",
    message: "加载项目失败",
  });

  useNotificationStore.getState().notifications[0].actions?.[0].onClick();
  expect(retry).toHaveBeenCalledOnce();
});

it("leaves class-marked error content inline instead of turning it into a toast", async () => {
  render(
    <>
      <ErrorToastBridge />
      <div data-testid="region" className="file-viewer-status--error">
        <span className="nested-error">读取 diff 失败</span>
      </div>
    </>,
  );

  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(useNotificationStore.getState().notifications).toHaveLength(0);
  const region = document.querySelector('[data-testid="region"]') as HTMLElement;
  expect(region.style.display).not.toBe("none");
});

it("never promotes a failed or denied tool call, even when it opts in", async () => {
  render(
    <>
      <ErrorToastBridge />
      <div className="bui-tool" data-tool-status="denied">
        <span className="bui-tool-result" data-tool-failure="true" data-error-toast="toast">
          Do not discard user changes for automatic baseline comparisons.
        </span>
      </div>
      <div className="bui-tool" data-tool-status="failed">
        <span className="bui-tool-error" data-error-toast="toast">
          Command failed with exit code 1
        </span>
      </div>
    </>,
  );

  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(useNotificationStore.getState().notifications).toHaveLength(0);
});

it("leaves a plain inline error in place and never hides it", async () => {
  render(
    <>
      <ErrorToastBridge />
      <div data-testid="inline" role="alert">
        对话加载失败，请重试
      </div>
      <div data-testid="wrapper" data-error-toast="off">
        <div data-testid="nested" role="alert">表单必填项</div>
      </div>
    </>,
  );

  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(useNotificationStore.getState().notifications).toHaveLength(0);
  for (const id of ["inline", "nested"]) {
    const node = document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    expect(node.style.display).not.toBe("none");
    expect(node).not.toHaveAttribute("data-synax-error-toast-source");
  }
});

it("drops a missing-resource region for a conversation the user just deleted", async () => {
  markRuntimeResourcePendingRemoval("ars_side");
  render(
    <>
      <ErrorToastBridge />
      <div data-testid="deleted" role="alert">
        Agent runtime resource not found: ars_side
        <button type="button">重试</button>
      </div>
      <div data-testid="unrelated" role="alert">
        Agent runtime resource not found: ars_untouched
      </div>
    </>
  );

  await waitFor(() => {
    const deleted = document.querySelector('[data-testid="deleted"]') as HTMLElement;
    expect(deleted).toHaveStyle({ display: "none" });
  });
  
  expect(useNotificationStore.getState().notifications).toHaveLength(0);
  const unrelated = document.querySelector('[data-testid="unrelated"]') as HTMLElement;
  expect(unrelated.style.display).not.toBe("none");
});

it("uses a warning toast for warning-toned opt-in regions", async () => {
  render(
    <>
      <ErrorToastBridge />
      <p data-error-toast="toast" role="alert" className="border-warning/25 text-xs">
        写入已暂停
      </p>
      <div data-error-toast="toast" data-error-toast-tone="warning" role="alert">
        需要桌面权限
      </div>
    </>,
  );

  await waitFor(() => {
    expect(useNotificationStore.getState().notifications).toHaveLength(2);
  });
  expect(useNotificationStore.getState().notifications.map((n) => n.type)).toEqual([
    "warning",
    "warning",
  ]);
});
