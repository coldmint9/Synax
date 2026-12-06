import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMenuProvider } from "../../../../shared/ui/context-menu/ContextMenuProvider";
import { useShellStore } from "../../../../shared/state/shellStore";
import { useFlowStore } from "../../data/flow-store";
import { WorkbenchFlowDirectory } from "../WorkbenchFlowDirectory";

vi.mock("../MemberSettings", () => ({ MemberSettings: () => null }));

beforeEach(() => {
  window.localStorage.clear();
  useFlowStore.getState().reset();
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale: "zh" },
  }));
  useFlowStore.getState().setSummaries([
    {
      channelId: "g1",
      projectId: "p1",
      name: "synax迭代",
      kind: "group",
      headSeq: 1,
      lastPreview: "",
      unread: 0,
      activeThreads: 0,
    },
    {
      channelId: "d1",
      projectId: "p1",
      name: "调研",
      kind: "direct",
      headSeq: 1,
      lastPreview: "",
      unread: 0,
      activeThreads: 0,
    },
  ]);
  useFlowStore.getState().setDirectory([
    {
      member: { agentId: "a1", name: "调研", role: "研究", hue: 10 },
      channels: [
        { channelId: "g1", name: "synax迭代", kind: "group" },
        { channelId: "d1", name: "调研", kind: "direct" },
      ],
      directChannelId: "d1",
    },
  ]);
});

describe("flow group row", () => {
  it("does not show a group room or an entry to create one", () => {
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <WorkbenchFlowDirectory defaultProjectId="p1" />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "调研" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /#synax迭代/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "发起群聊" })).toBeNull();
    expect(useFlowStore.getState().hiddenChannelIds.g1).toBe(true);
    expect(useFlowStore.getState().summaries.g1).toBeUndefined();
  });
});
