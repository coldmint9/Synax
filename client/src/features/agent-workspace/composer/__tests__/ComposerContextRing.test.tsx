import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ContextUsageSnapshot } from "../../../../adapters/transport/agentRuntime";
import { readSessionContextUsage } from "../../contextUsage";
import { ComposerContextRing } from "../ComposerContextRing";
import { useShellStore } from "../../../../shared/state/shellStore";

const usage: ContextUsageSnapshot = {
  version: 1,
  source: "provider",
  stepId: "step-1",
  total: 1200,
  limit: 2400,
  measuredAt: "2026-10-22T10:00:00.000Z",
  composition: {
    version: 2,
    messages: 600,
    tools: 300,
    mcp: 50,
    skills: 50,
    system: 200,
    total: 1200,
    measuredAt: "2026-10-22T10:00:00.000Z",
  },
};

describe("ComposerContextRing", () => {
  beforeEach(() => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, locale: "zh" },
    }));
  });

  it("renders nothing before a context measurement exists", () => {
    const { container } = render(<ComposerContextRing usage={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("shows only the provider-measured usage on hover", async () => {
    const user = userEvent.setup();
    render(<ComposerContextRing usage={usage} />);
    const button = screen.getByRole("button", { name: /上次请求占用 50%/ });
    expect(button).toBeInTheDocument();

    await user.hover(button);
    const panel = await screen.findByRole("tooltip");
    expect(panel).toHaveClass("composer-context-ring__floating");
    await waitFor(() =>
      expect(within(panel).getByText("1.2K / 2400")).toBeInTheDocument(),
    );
    expect(within(panel).getByText("50%")).toBeInTheDocument();
    expect(within(panel).getByText(/上一次有用量回报的请求/)).toBeInTheDocument();
    
    expect(within(panel).queryByText("消息")).toBeNull();
    expect(within(panel).queryByText("工具")).toBeNull();
    expect(within(panel).queryByText("600")).toBeNull();
    expect(within(panel).queryByText(/tokens\/s/)).toBeNull();
  });

  it("keeps legacy measurements unattributed when a model is selected", () => {
    const session = { sessionMetadata: { contextUsage: usage } };
    expect(readSessionContextUsage(session)).toMatchObject({ total: 1200 });
    expect(readSessionContextUsage(session, "claude-sonnet-5-5-thinking")).toBeNull();
  });

  it("shows the committed estimate until a new request reports measured usage", () => {
    const previous = { ...usage, modelId: "deepseek", total: 740_500, limit: 1_000_000 };
    const session = { sessionMetadata: {
      contextUsage: previous,
      contextCompactionEstimate: {
        modelRef: "provider/deepseek", total: 25_300, limit: 1_000_000,
        completedAt: "2026-10-22T10:01:00.000Z",
      },
    } };
    const ring = () => <ComposerContextRing usage={readSessionContextUsage(session, "deepseek", "provider/deepseek")} />;
    const { rerender } = render(ring());
    expect(screen.getByRole("button", { name: /压缩后估算.*25.3K/ })).toBeInTheDocument();
    session.sessionMetadata.contextUsage = { ...previous, total: 26_800, measuredAt: "2026-10-22T10:02:00.000Z" };
    rerender(ring());
    expect(screen.getByRole("button", { name: /上次请求占用.*26.8K/ })).toBeInTheDocument();
  });

  it("clears the previous model's reading on a model switch and restores it on switch back", () => {
    const session = { sessionMetadata: { contextUsage: { ...usage, modelId: "deepseek-flash", total: 602_089, limit: 1_000_000 } } };
    const ring = (model: string) => <ComposerContextRing usage={readSessionContextUsage(session, model)} />;
    const { rerender } = render(ring("deepseek-flash"));
    expect(screen.getByRole("button", { name: /60.2%/ })).toBeInTheDocument();
    rerender(ring("claude-sonnet-5-5-thinking"));
    expect(screen.queryByRole("button")).toBeNull();
    rerender(ring("deepseek-flash"));
    expect(screen.getByRole("button", { name: /60.2%/ })).toBeInTheDocument();
  });

  it("marks near-full windows with the warning tone", () => {
    const { container } = render(
      <ComposerContextRing usage={{ ...usage, total: 2300 }} />,
    );
    expect(
      container
        .querySelector(".composer-context-ring__value")
        ?.getAttribute("data-tone"),
    ).toBe("danger");
  });

});
