import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { SessionLiveStatus } from "../SessionLiveStatus";
import { useRuntimeConnectionStore } from "../../../shared/state/runtimeConnectionStore";

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh",
    t: (key: string) =>
      ({
        sessionLiveStalled: "实时连接中断，正在重连",
        sessionLiveStalledHint: "正在从服务端重新同步；新步骤可能暂时看不到",
      })[key] ?? key,
  }),
}));

beforeEach(() => useRuntimeConnectionStore.setState({ sessions: {}, stalled: {} }));

it("stays invisible while the stream is live", () => {
  const { container } = render(<SessionLiveStatus sessionId="s" />);
  expect(container.firstChild).toBeNull();
});

it("announces a stalled stream without taking over the transcript", () => {
  useRuntimeConnectionStore.setState({ stalled: { s: true } });
  render(<SessionLiveStatus sessionId="s" />);
  const status = screen.getByRole("status");
  expect(status.textContent).toContain("实时连接中断");
  expect(status.getAttribute("title")).toContain("重新同步");
});

it("only reports the session it belongs to", () => {
  useRuntimeConnectionStore.setState({ stalled: { other: true } });
  const { container } = render(<SessionLiveStatus sessionId="s" />);
  expect(container.firstChild).toBeNull();
});
