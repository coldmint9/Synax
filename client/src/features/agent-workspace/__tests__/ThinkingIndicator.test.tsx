import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { useShellStore } from "../../../shared/state/shellStore";
import { ThinkingIndicator } from "../ThinkingIndicator";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(0));
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale: "zh" },
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ThinkingIndicator", () => {
  it("reads as the thinking mark plus the wait label", () => {
    const { container } = render(<ThinkingIndicator />);
    const status = screen.getByRole("status");

    expect(screen.getByTestId("thinking-indicator")).toHaveAttribute("data-phase", "thinking");
    
    expect(screen.getByTestId("thinking-indicator")).toHaveClass(
      "status-indicator",
      "session-thinking-status",
    );
    expect(status).toHaveAccessibleName("正在思考");
    
    const mark = container.querySelector("[data-testid='thinking-state-mark']");
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute("data-state", "think");
    expect(mark).toHaveAttribute("data-live", "true");
    expect(screen.getByText("正在思考")).toBeVisible();
    expect(container.querySelector(".ascii-thinking-art")).toBeNull();
  });

  it("keeps one status through a long wait without a reassurance stage", async () => {
    const { container } = render(<ThinkingIndicator />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    expect(screen.getByTestId("thinking-indicator")).toHaveAttribute("data-phase", "thinking");
    expect(screen.getByRole("status")).toHaveAccessibleName("正在思考");
    expect(container.querySelector("[data-testid='thinking-state-mark']")).not.toBeNull();
    expect(screen.queryByText(/仍在思考/)).not.toBeInTheDocument();
  });

  it("never adds a second description line or network hint", async () => {
    const { container } = render(<ThinkingIndicator />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(screen.getByRole("status")).toHaveAccessibleName("正在思考");
    expect(container.querySelector(".status-indicator__description")).toBeNull();
    expect(screen.queryByText(/响应有点久|网络或供应商/)).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a custom operation label after a long wait without model-specific hints", () => {
    render(<ThinkingIndicator label="正在压缩上下文" />);
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByTestId("thinking-indicator")).toHaveClass("session-thinking-status");
    expect(screen.getByRole("status")).toHaveAccessibleName("正在压缩上下文");
    expect(screen.getByText("正在压缩上下文")).toBeVisible();
    expect(screen.getByTestId("thinking-state-mark")).toHaveAttribute("data-state", "wait");
    expect(screen.queryByText(/网络|字节|仍在思考/)).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns to the plain status after a custom operation ends", () => {
    const { rerender, unmount } = render(<ThinkingIndicator label="正在压缩上下文" />);
    rerender(<ThinkingIndicator />);
    expect(screen.getByRole("status")).toHaveAccessibleName("正在思考");
    expect(vi.getTimerCount()).toBe(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds one calm status while other live rows carry the work", () => {
    render(<ThinkingIndicator quiet />);
    expect(screen.getByTestId("thinking-indicator")).toHaveAttribute("data-phase", "working");
    expect(screen.getByTestId("thinking-indicator")).toHaveClass("session-thinking-status");
    expect(screen.getByRole("status")).toHaveAccessibleName("正在处理");
    expect(screen.getByTestId("thinking-state-mark")).toHaveAttribute("data-state", "wait");
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByRole("status")).toHaveAccessibleName("正在处理");
    expect(screen.queryByText(/响应有点久|仍在思考/)).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the accessible status localized in English", () => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, locale: "en" },
    }));
    render(<ThinkingIndicator />);

    expect(screen.getByRole("status")).toHaveAccessibleName("Thinking");
  });
});
