import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GlobalConfig } from "../../../shared/contracts/config";
import { useFlowEntryStore } from "../../flow/flow-entry";
import { FlowRouterSection } from "./FlowRouterSection";

function config(flow?: GlobalConfig["flow"]): GlobalConfig {
  return {
    version: 1,
    providers: [
      {
        id: "custom-api:deepseek",
        label: "DeepSeek",
        status: "live",
        kind: "api",
        caps: { canFollowUp: true, canCancel: true },
        models: [
          { id: "deepseek-flash", label: "DeepSeek Flash" },
          { id: "deepseek-chat", label: "DeepSeek Chat" },
        ],
      },
    ],
    defaultProviderId: "custom-api:deepseek",
    defaultApiProviderId: "custom-api:deepseek",
    providerConnections: {
      "custom-api:deepseek": { providerId: "custom-api:deepseek", apiKeyMasked: "sk-••••" },
    },
    mcpServers: [],
    webSearch: { enabled: false } as GlobalConfig["webSearch"],
    limits: { maxAgentsPerProject: 3, agentTimeoutMs: 600000 },
    features: { allowProjectConnectionOverride: false },
    updatedAt: "2026-11-12T00:00:00.000Z",
    updatedBy: "test",
    ...(flow ? { flow } : {}),
  };
}

const entrySwitch = () => screen.getByRole("switch", { name: "启用 Flow" });

beforeEach(() => {
  useFlowEntryStore.setState({ enabled: false, loaded: false });
});

describe("FlowRouterSection", () => {
  it("opens the entry when the config never wrote the switch", () => {
    render(<FlowRouterSection config={config()} providers={config().providers} onUpdate={vi.fn()} />);
    expect(entrySwitch()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("路由模型")).toBeTruthy();
  });

  it("keeps the router hidden while the entry is explicitly off", () => {
    render(<FlowRouterSection config={config({ enabled: false })} providers={config().providers} onUpdate={vi.fn()} />);
    expect(entrySwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText("路由模型")).toBeNull();
  });

  it("opens the entry and keeps the router defaults", async () => {
    const onUpdate = vi.fn(async () => {});
    render(
      <FlowRouterSection
        config={config({ enabled: false, memberAgent: false })}
        providers={config().providers}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.click(entrySwitch());
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith({
        flow: { enabled: true, memberAgent: false, router: { model: null, reasoningEffort: "none" } },
      }),
    );
    
    expect(useFlowEntryStore.getState().enabled).toBe(true);
  });

  it("keeps the configured router when the entry is switched on", async () => {
    const onUpdate = vi.fn(async () => {});
    render(
      <FlowRouterSection
        config={config({ enabled: false, memberAgent: false, router: { model: "custom-api:deepseek/deepseek-chat", reasoningEffort: "low" } })}
        providers={config().providers}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.click(entrySwitch());
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith({
        flow: {
          enabled: true,
          memberAgent: false,
          router: { model: "custom-api:deepseek/deepseek-chat", reasoningEffort: "low" },
        },
      }),
    );
  });

  it("shows the automatic deepseek-flash default and direct routing", () => {
    render(
      <FlowRouterSection config={config({ enabled: true })} providers={config().providers} onUpdate={vi.fn()} />,
    );
    expect(screen.getByText(/deepseek-flash/)).toBeTruthy();
    expect(screen.getByText("直接路由")).toBeTruthy();
  });

  it("shows the configured model and effort without touching config", async () => {
    const onUpdate = vi.fn(async () => {});
    render(
      <FlowRouterSection
        config={config({ enabled: true, router: { model: "custom-api:deepseek/deepseek-chat", reasoningEffort: "low" } })}
        providers={config().providers}
        onUpdate={onUpdate}
      />,
    );
    await waitFor(() => expect(screen.getByText("DeepSeek · DeepSeek Chat")).toBeTruthy());
    expect(screen.getByText("低")).toBeTruthy();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("writes the entry and both fields when the thinking strength changes", async () => {
    const onUpdate = vi.fn(async () => {});
    render(
      <FlowRouterSection
        config={config({
          enabled: true,
          memberAgent: false,
          router: { model: "custom-api:deepseek/deepseek-chat", reasoningEffort: "none" },
        })}
        providers={config().providers}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.click(screen.getByText("直接路由"));
    fireEvent.click(await screen.findByText("低"));
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith({
        flow: {
          enabled: true,
          memberAgent: false,
          router: { model: "custom-api:deepseek/deepseek-chat", reasoningEffort: "low" },
        },
      }),
    );
  });

  it("keeps showing a configured model that is no longer available", () => {
    render(
      <FlowRouterSection
        config={config({ enabled: true, router: { model: "gone/model" } })}
        providers={config().providers}
        onUpdate={vi.fn()}
      />,
    );
    expect(screen.getByText(/gone\/model.*不可用/)).toBeTruthy();
  });
});
