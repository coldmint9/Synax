import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SessionCacheCard } from "../SessionCacheCard";
import type { SessionCacheUsage } from "../../../adapters/transport/agentRuntime";
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "zh" }),
}));
const latest = {
  stepId: "latest",
  measuredAt: "2026-09-17T16:00:00Z",
  model: "test",
  unit: "request" as const,
  inputTokens: 88169,
  cacheReadTokens: 0,
  ratio: 0,
  status: "reported" as const,
  inputSource: "raw:input_tokens",
  cacheSource: "raw:input_tokens_details.cached_tokens",
};
const summary = {
  inputTokens: 4362282,
  cacheReadTokens: 811648,
  ratio: 0.17027139947575276,
  weightedRatio: 811648 / 4362282,
  empty: 0,
  aggregated: 0,
  samples: 75,
  matched: 75,
  missing: 0,
  invalid: 0,
};
const cache: SessionCacheUsage = {
  latest,
  recent: { ...summary, ratio: 0, samples: 10, matched: 10 },
  session: summary,
  pending: 1,
  recentSamples: [latest],
};

describe("cache statistics evidence", () => {
  it("shows latest and per-request average without the removed diagnostic rows", () => {
    render(<SessionCacheCard cache={cache} />);
    expect(screen.getByText("17.0%")).toBeTruthy();
    expect(screen.queryByText("最近 10 次平均")).toBeNull();
    expect(screen.queryByText("API 返回值与计算依据")).toBeNull();
    expect(screen.getAllByText("0.0%").length).toBeGreaterThan(0);
    expect(screen.queryByText("1 个请求等待 usage")).toBeNull();
    expect(screen.queryByText(/811,648 \/ 4,362,282 tokens/)).toBeNull();
    expect(
      screen.queryByText(/raw:input_tokens_details.cached_tokens/),
    ).toBeNull();
  });
  it("shows coverage for incomplete data and never falls back to an earlier hit", () => {
    render(
      <SessionCacheCard
        cache={{
          ...cache,
          latest: {
            ...latest,
            ratio: null,
            cacheReadTokens: null,
            status: "missing",
          },
          recentSamples: [],
          session: { ...summary, samples: 10, matched: 8, missing: 2 },
        }}
      />,
    );
    expect(screen.getAllByText("部分数据 8/10")).toHaveLength(2);
    expect(screen.getByText("—")).toBeTruthy();
  });
  it("renders unavailable data without claiming a zero hit", () => {
    render(<SessionCacheCard />);
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.queryByText("0.0%")).toBeNull();
  });
  it("uses cumulative measured usage and its coverage for the weighted rate", () => {
    const totals = { input: 300, output: 30, reasoning: 0, total: 330, cacheRead: 200, cacheReadRatio: 0.5 };
    const observed = { requests: 12, recorded: 12, missing: 0, complete: true, cacheMatched: 9 };
    render(<SessionCacheCard cache={cache} usage={{ self: totals, tree: totals }} coverage={{ self: observed, tree: observed }} />);
    expect(screen.getByText("17.0%")).toBeInTheDocument();
    expect(screen.getByText("50.0%")).toBeInTheDocument();
    expect(screen.getByText("部分数据 9/12")).toBeInTheDocument();
  });
});
