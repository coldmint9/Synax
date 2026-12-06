import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RetryIndicator } from "../RetryIndicator";
import { useShellStore } from "../../../shared/state/shellStore";
import type { LlmRetryState } from "../../../adapters/transport/sessionLive";

const retry: LlmRetryState = {
  reason: "rate_limit", phase: "waiting", group: 1, attempt: 1, maxRetries: 10,
  nextRetryAt: null, error: "HTTP 429: Too many requests",
};

beforeEach(() => {
  vi.useFakeTimers();
  
  vi.setSystemTime(new Date(2026, 10, 16, 14, 30, 0, 0));
  useShellStore.setState(state => ({ preferences: { ...state.preferences, locale: "zh" } }));
});
afterEach(() => {
  
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("counts down without announcing each timer tick and hides immediately on recovery", () => {
  const waiting = { ...retry, nextRetryAt: Date.now() + 300_000 };
  const { rerender } = render(<RetryIndicator retry={waiting} />);
  expect(screen.getByTestId("retry-indicator")).toBeVisible();
  expect(screen.getByText("第 1/10 次重试 · 300 秒后重试")).toBeVisible();
  const announcement = screen.getByRole("status").textContent;
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("第 1/10 次重试 · 299 秒后重试")).toBeVisible();
  expect(screen.getByRole("status").textContent).toBe(announcement);

  rerender(<RetryIndicator retry={{ ...retry, phase: "retrying" }} />);
  expect(screen.getByText("第 1/10 次重试 · 正在重试 · 已等待 0 秒")).toBeVisible();
  
  const retryingAnnouncement = screen.getByRole("status").textContent;
  act(() => vi.advanceTimersByTime(3000));
  expect(screen.getByText("第 1/10 次重试 · 正在重试 · 已等待 3 秒")).toBeVisible();
  expect(screen.getByRole("status").textContent).toBe(retryingAnnouncement);
  rerender(<RetryIndicator retry={{ ...retry, phase: "recovered" }} />);
  expect(screen.queryByTestId("retry-indicator")).not.toBeInTheDocument();
  expect(vi.getTimerCount()).toBe(0);
});

it("describes a network retry without an empty retry budget or a fictional countdown", () => {
  render(<RetryIndicator retry={{ ...retry, reason: "network", maxRetries: 0 }} />);
  expect(screen.getByRole("status")).toHaveTextContent("网络连接异常");
  expect(screen.getByText("第 1 次重试 · 正在重试 · 已等待 0 秒")).toBeVisible();
  expect(screen.queryByText(/0 秒后|1\/0|第 1 组/)).not.toBeInTheDocument();
});

it("names a refusal retry instead of blaming the upstream", () => {
  render(<RetryIndicator retry={{ ...retry, reason: "refusal", maxRetries: 1, attempt: 1 }} />);
  expect(screen.getByRole("status")).toHaveTextContent("模型拒答，正在重试");
  expect(screen.getByText("第 1/1 次重试 · 正在重试 · 已等待 0 秒")).toBeVisible();
});

it("keeps an elapsed countdown nonnegative and clears the timer on unmount", () => {
  const { unmount } = render(<RetryIndicator retry={{ ...retry, nextRetryAt: Date.now() + 1000 }} />);
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByText("第 1/10 次重试 · 即将重试…")).toBeVisible();
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("supports English status and exhausted retries", () => {
  useShellStore.setState(state => ({ preferences: { ...state.preferences, locale: "en" } }));
  const { unmount } = render(<RetryIndicator retry={{ ...retry, reason: "upstream", phase: "exhausted", attempt: 10, nextRetryAt: Date.now() + 1000 }} />);
  expect(screen.getByRole("status")).toHaveTextContent("Upstream service unavailable");
  expect(screen.getByText("Failed after 10 retries")).toBeVisible();
  expect(screen.getByTestId("retry-indicator")).toHaveAttribute("data-active", "false");
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps one shared interval across phase changes instead of rescheduling", () => {
  const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
  const waiting = { ...retry, nextRetryAt: Date.now() + 300_000 };
  const { rerender, unmount } = render(<RetryIndicator retry={waiting} />);
  expect(setIntervalSpy).toHaveBeenCalledTimes(1);

  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("第 1/10 次重试 · 299 秒后重试")).toBeVisible();

  rerender(<RetryIndicator retry={{ ...retry, phase: "retrying" }} />);
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("第 1/10 次重试 · 正在重试 · 已等待 1 秒")).toBeVisible();
  
  expect(setIntervalSpy).toHaveBeenCalledTimes(1);

  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
