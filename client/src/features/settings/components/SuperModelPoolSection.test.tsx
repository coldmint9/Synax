import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GlobalConfig } from "../../../shared/contracts/config";
import type { SuperCodingConfig } from "../../../../../packages/contracts/super-coding";
import { SuperModelPoolSection } from "./SuperModelPoolSection";

const OPUS = "anthropic/claude-opus-4.5";
const SONNET = "anthropic/claude-sonnet-4.5";

function config(
  superCoding: Partial<SuperCodingConfig> = {},
): GlobalConfig {
  return {
    version: 1,
    providers: [
      {
        id: "anthropic",
        label: "Anthropic",
        status: "live",
        kind: "api",
        caps: { canFollowUp: true, canCancel: true },
        models: [
          { id: "claude-opus-4.5", label: "Opus 4.5" },
          { id: "claude-sonnet-4.5", label: "Sonnet 4.5" },
        ],
      },
    ],
    defaultProviderId: "anthropic",
    defaultApiProviderId: "anthropic",
    providerConnections: {},
    mcpServers: [],
    webSearch: { enabled: false } as GlobalConfig["webSearch"],
    limits: { maxAgentsPerProject: 3, agentTimeoutMs: 600000 },
    features: { allowProjectConnectionOverride: false },
    updatedAt: "2026-10-29T00:00:00.000Z",
    updatedBy: "test",
    superCoding: {
      models: [
        {
          id: OPUS,
          label: "Anthropic · Opus 4.5",
          enabled: true,
          tags: ["deep-reasoning"],
        },
      ],
      routes: [],
      defaultModel: "",
      maxNodes: 8,
      maxConcurrent: 2,
      ...superCoding,
    },
  };
}

function savedPatch(onUpdate: ReturnType<typeof vi.fn>) {
  return onUpdate.mock.calls[0][0] as { superCoding: SuperCodingConfig };
}

describe("SuperModelPoolSection", () => {
  it("shows the configured pool and tags", () => {
    render(<SuperModelPoolSection config={config()} onUpdate={vi.fn()} />);
    expect(screen.getAllByText("Anthropic · Opus 4.5").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "深度推理" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("saves silently: no save button and no saved label", () => {
    render(<SuperModelPoolSection config={config()} onUpdate={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    expect(screen.queryByText("已保存")).toBeNull();
  });

  it("adds an available provider model to the pool and saves it", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    fireEvent.change(screen.getByLabelText("添加模型"), {
      target: { value: SONNET },
    });
    expect(screen.getAllByText(/claude-sonnet-4.5/).length).toBeGreaterThan(0);

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(savedPatch(onUpdate).superCoding.models).toHaveLength(2);
  });

  it("refuses an all-disabled pool and says why instead of writing it", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByRole("switch", { name: /启用|停用/ }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "至少启用一个模型，或移除全部模型以跟随主会话",
    );
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("saves an empty pool as follow the session model", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(
      <SuperModelPoolSection
        config={config({ models: [] })}
        onUpdate={onUpdate}
      />,
    );
    expect(
      screen.getByText("未配置模型池：子代理跟随主会话模型。"),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("节点上限"), { target: { value: "10" } });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(savedPatch(onUpdate).superCoding.models).toEqual([]);
  });

  it("writes routes and budgets in one debounced save", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    fireEvent.change(screen.getByLabelText("实现"), { target: { value: OPUS } });
    fireEvent.change(screen.getByLabelText("节点上限"), { target: { value: "10" } });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    const saved = savedPatch(onUpdate).superCoding;
    expect(saved.maxNodes).toBe(10);
    expect(saved.routes).toEqual([{ taskTypes: ["implement"], model: OPUS }]);
  });

  it("keeps a stored concurrency above the default and saves it unchanged", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(
      <SuperModelPoolSection
        config={config({ maxConcurrent: 9 })}
        onUpdate={onUpdate}
      />,
    );
    const input = screen.getByLabelText("并发") as HTMLInputElement;
    expect(input.value).toBe("9");
    expect(input.max).toBe("");

    fireEvent.change(screen.getByLabelText("节点上限"), { target: { value: "10" } });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(savedPatch(onUpdate).superCoding.maxConcurrent).toBe(9);
  });

  it("keeps typed digits and saves any whole concurrency above the minimum", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    const input = screen.getByLabelText("并发") as HTMLInputElement;
    expect(input.min).toBe("1");
    expect(input.max).toBe("");

    
    fireEvent.change(input, { target: { value: "4" } });
    expect(input.value).toBe("4");
    fireEvent.change(input, { target: { value: "40" } });
    expect(input.value).toBe("40");

    fireEvent.blur(input);
    expect(input.value).toBe("40");

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(savedPatch(onUpdate).superCoding.maxConcurrent).toBe(40);
  });

  it("normalizes a below-minimum concurrency on blur instead of mid-typing", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    const input = screen.getByLabelText("并发") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "0" } });
    expect(input.value).toBe("0");
    expect(onUpdate).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(input.value).toBe("1");

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(savedPatch(onUpdate).superCoding.maxConcurrent).toBe(1);
  });

  it("saves a node budget above the old 12-node cap", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    const input = screen.getByLabelText("节点上限") as HTMLInputElement;
    expect(input.min).toBe("4");
    expect(input.max).toBe("");

    
    
    fireEvent.change(input, { target: { value: "2" } });
    expect(input.value).toBe("2");
    expect(onUpdate).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "20" } });
    expect(input.value).toBe("20");
    fireEvent.blur(input);
    expect(input.value).toBe("20");

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(savedPatch(onUpdate).superCoding.maxNodes).toBe(20);
  });

  it("saves a four-way limit", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    fireEvent.change(screen.getByLabelText("并发"), { target: { value: "4" } });

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(savedPatch(onUpdate).superCoding.maxConcurrent).toBe(4);
  });

  it("surfaces a rejected write instead of claiming success", async () => {
    const onUpdate = vi.fn().mockRejectedValue(new Error("config rejected"));
    render(<SuperModelPoolSection config={config()} onUpdate={onUpdate} />);
    fireEvent.change(screen.getByLabelText("节点上限"), { target: { value: "10" } });

    expect((await screen.findByRole("alert")).textContent).toBe("config rejected");
    expect(screen.queryByText("已保存")).toBeNull();
  });

  it("drops a routed model that is no longer in the pool", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(
      <SuperModelPoolSection
        config={config({
          routes: [{ taskTypes: ["implement"], model: "anthropic/removed" }],
          defaultModel: "anthropic/removed",
        })}
        onUpdate={onUpdate}
      />,
    );
    
    
    expect((screen.getByLabelText("实现") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("默认模型") as HTMLSelectElement).value).toBe("");

    fireEvent.change(screen.getByLabelText("节点上限"), { target: { value: "10" } });
    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    const saved = savedPatch(onUpdate).superCoding;
    expect(saved.routes).toEqual([]);
    expect(saved.defaultModel).toBe("");
  });

  it("clears the routes and default model that named a removed model", async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    render(
      <SuperModelPoolSection
        config={config({
          models: [
            { id: OPUS, label: "Anthropic · Opus 4.5", enabled: true, tags: [] },
            { id: SONNET, label: "Anthropic · Sonnet 4.5", enabled: true, tags: [] },
          ],
          routes: [{ taskTypes: ["implement"], model: OPUS }],
          defaultModel: OPUS,
        })}
        onUpdate={onUpdate}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "移除 Anthropic · Opus 4.5" }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    const saved = savedPatch(onUpdate).superCoding;
    expect(saved.models.map((model) => model.id)).toEqual([SONNET]);
    expect(saved.routes).toEqual([]);
    expect(saved.defaultModel).toBe("");
  });
});
