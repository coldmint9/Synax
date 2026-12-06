import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useFlowStore } from "../../data/flow-store";
import { requestFlowOpen } from "../flow-open-target";
import { useFlowOpenTarget } from "../use-flow-open-target";

beforeEach(() => {
  useFlowStore.getState().reset();
});

describe("useFlowOpenTarget", () => {
  it("把铃铛交过来的目标频道切成当前频道", () => {
    useFlowStore.getState().setActiveChannel("ch_old");
    renderHook(() => useFlowOpenTarget());

    act(() => requestFlowOpen({ channelId: "ch_new" }));

    expect(useFlowStore.getState().activeChannelId).toBe("ch_new");
  });

  it("同一条目标只消费一次，返回页面时不会再跳一次", () => {
    renderHook(() => useFlowOpenTarget());
    act(() => requestFlowOpen({ channelId: "ch_new" }));
    act(() => useFlowStore.getState().setActiveChannel("ch_user_pick"));

    
    renderHook(() => useFlowOpenTarget());

    expect(useFlowStore.getState().activeChannelId).toBe("ch_user_pick");
  });
});
