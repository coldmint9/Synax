import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FLOW_ROUTER_DEFAULT_MODEL,
  FLOW_ROUTER_DEFAULT_REASONING_EFFORT,
  type FlowConfig,
} from "../../../../../packages/contracts/flow.js";
import type { SubagentModelOption } from "../../agent-runtime/subagent-models.js";
import {
  GatewayFlowRouterModel,
  buildFlowRouterMessages,
  type FlowRouterModelInput,
} from "../router-model-adapter.js";
import {
  FlowRouterModelUnavailableError,
  clearFlowRouterSettingsCache,
  resolveFlowRouterSettings,
  sanitizeFlowRouterSettings,
  type FlowRouterSettingsDeps,
} from "../router-settings.js";

const option = (providerId: string, modelId: string): SubagentModelOption => ({
  ref: `${providerId}/${modelId}`,
  providerId,
  modelId,
  label: `${providerId} · ${modelId}`,
});

const deps = (
  flow: FlowConfig | undefined,
  options: SubagentModelOption[],
  warn = vi.fn(),
): FlowRouterSettingsDeps & { warn: ReturnType<typeof vi.fn> } => ({
  config: () => ({ flow }),
  options: async () => options,
  warn,
});

beforeEach(() => clearFlowRouterSettingsCache());

describe("sanitizeFlowRouterSettings", () => {
  it("keeps only fields the router can use", () => {
    expect(sanitizeFlowRouterSettings(undefined)).toEqual({});
    expect(sanitizeFlowRouterSettings({ router: { model: "  ", reasoningEffort: "turbo" } })).toEqual({
      reasoningEffort: "none",
    });
    expect(sanitizeFlowRouterSettings({ router: { model: " p/m ", reasoningEffort: "low" } })).toEqual({
      model: "p/m",
      reasoningEffort: "low",
    });
  });
});

describe("resolveFlowRouterSettings", () => {
  it("defaults to deepseek-flash with thinking off", async () => {
    const d = deps(undefined, [option("custom-api:deepseek", "deepseek-chat"), option("custom-api:deepseek", "deepseek-flash")]);
    const settings = await resolveFlowRouterSettings({ projectId: "p1", deps: d });
    expect(settings).toEqual({
      model: `custom-api:deepseek/${FLOW_ROUTER_DEFAULT_MODEL}`,
      reasoningEffort: FLOW_ROUTER_DEFAULT_REASONING_EFFORT,
      source: "auto",
    });
    expect(d.warn).not.toHaveBeenCalled();
  });

  it("prefers a flash model on a deepseek provider over other flash models", async () => {
    const settings = await resolveFlowRouterSettings({
      projectId: "p1",
      deps: deps(undefined, [option("google", "gemini-2.5-flash"), option("custom-api:deepseek", "deepseek-flash")]),
    });
    expect(settings.model).toBe("custom-api:deepseek/deepseek-flash");
  });

  it("falls back to the gateway default and warns when no flash model is configured", async () => {
    const d = deps(undefined, [option("openai", "gpt-4o-mini")]);
    const settings = await resolveFlowRouterSettings({ projectId: "p1", deps: d });
    expect(settings).toEqual({ reasoningEffort: "none", source: "default", warning: expect.any(String) });
    expect(settings.model).toBeUndefined();
    expect(d.warn).toHaveBeenCalledWith(expect.stringContaining(FLOW_ROUTER_DEFAULT_MODEL));
  });

  it("uses the configured model and effort", async () => {
    const settings = await resolveFlowRouterSettings({
      projectId: "p1",
      deps: deps({ router: { model: "openai/gpt-4o-mini", reasoningEffort: "low" } }, [option("openai", "gpt-4o-mini")]),
    });
    expect(settings).toEqual({ model: "openai/gpt-4o-mini", reasoningEffort: "low", source: "configured" });
  });

  it("accepts a bare model id only when it is unambiguous", async () => {
    const ok = await resolveFlowRouterSettings({
      projectId: "p1",
      deps: deps({ router: { model: "deepseek-flash" } }, [option("custom-api:deepseek", "deepseek-flash")]),
    });
    expect(ok.model).toBe("custom-api:deepseek/deepseek-flash");
    await expect(
      resolveFlowRouterSettings({
        projectId: "p2",
        deps: deps({ router: { model: "deepseek-flash" } }, [option("a", "deepseek-flash"), option("b", "deepseek-flash")]),
      }),
    ).rejects.toBeInstanceOf(FlowRouterModelUnavailableError);
  });

  it("never silently swaps a configured model that is gone", async () => {
    await expect(
      resolveFlowRouterSettings({ projectId: "p1", deps: deps({ router: { model: "gone/model" } }, [option("openai", "gpt-4o-mini")]) }),
    ).rejects.toThrow(/not configured/);
  });

  it("applies a change on the next call", async () => {
    let flow: FlowConfig | undefined = { router: { model: "openai/gpt-4o-mini" } };
    const options = [option("openai", "gpt-4o-mini"), option("custom-api:deepseek", "deepseek-flash")];
    const d: FlowRouterSettingsDeps = { config: () => ({ flow }), options: async () => options, now: () => 0 };
    expect((await resolveFlowRouterSettings({ projectId: "p1", deps: d })).model).toBe("openai/gpt-4o-mini");
    flow = { router: { model: null, reasoningEffort: "none" } };
    const later: FlowRouterSettingsDeps = { ...d, now: () => 5_000 };
    expect((await resolveFlowRouterSettings({ projectId: "p1", deps: later })).model).toBe(
      "custom-api:deepseek/deepseek-flash",
    );
  });
});

describe("GatewayFlowRouterModel", () => {
  const input = {
    projectId: "p1",
    channel: { id: "ch", kind: "container", name: "主线" },
    batch: [{ messageId: "m1", seq: 1, text: "改个按钮" }],
    recent: [],
    threads: [],
    members: [],
    candidateRoles: [],
  } as unknown as FlowRouterModelInput;

  it("passes the configured model and thinking strength to the gateway", async () => {
    const generate = vi.fn(async () => ({ object: { decisions: [] }, result: { text: "" } })) as never;
    const model = new GatewayFlowRouterModel(generate, async () => ({
      model: "custom-api:deepseek/deepseek-flash",
      reasoningEffort: "none",
      source: "auto",
    }));
    await model.route(input);
    const request = (generate as unknown as { mock: { calls: Array<[Record<string, unknown>]> } }).mock.calls[0]![0];
    expect(request.model).toBe("custom-api:deepseek/deepseek-flash");
    expect(request.reasoningEffort).toBe("none");
    expect(request.maxRetries).toBe(0);
  });

  it("sends no model override when nothing is configured", async () => {
    const generate = vi.fn(async () => ({ object: { decisions: [] }, result: { text: "" } })) as never;
    const model = new GatewayFlowRouterModel(generate, async () => ({ reasoningEffort: "none", source: "default" }));
    await model.route(input);
    const request = (generate as unknown as { mock: { calls: Array<[Record<string, unknown>]> } }).mock.calls[0]![0];
    expect("model" in request).toBe(false);
    expect(request.reasoningEffort).toBe("none");
  });

  it("does not fail the probe before any message named a project", async () => {
    const generate = vi.fn(async () => ({ object: { ok: true }, result: { text: "" } })) as never;
    const model = new GatewayFlowRouterModel(generate, async () => ({ reasoningEffort: "none", source: "default" }));
    await expect(model.probe()).resolves.toBeUndefined();
    expect(generate).not.toHaveBeenCalled();
  });

  const routeWith = async (decisions: unknown[], modelInput = input) => {
    
    
    const generate = vi.fn(async (_request: unknown, schema: { parse: (value: unknown) => unknown }) => ({
      object: schema.parse({ decisions }),
      result: { text: "" },
    })) as never;
    const model = new GatewayFlowRouterModel(generate, async () => ({ reasoningEffort: "none", source: "default" }));
    return model.route(modelInput);
  };

  it("keeps the workflow mode a new_thread decision asked for", async () => {
    const output = await routeWith([{ messageIds: ["m1"], action: "new_thread", owner: "阿澈", mode: "goal", confidence: 0.9 }]);
    expect(output.decisions[0]).toMatchObject({ action: "new_thread", mode: "goal" });
  });

  it("reads the mode word loosely but only as one of the three modes", async () => {
    const output = await routeWith([
      { messageIds: ["m1"], action: "new_thread", mode: " Super ", confidence: 0.9 },
      { messageIds: ["m1"], action: "new_thread", focus: "另一件", mode: "deep", confidence: 0.9 },
    ]);
    expect(output.decisions[0]).toMatchObject({ mode: "super" });
    
    expect(output.decisions[1]).not.toHaveProperty("mode");
    expect(output.decisions[1]).toMatchObject({ action: "new_thread", focus: "另一件" });
  });

  it("ignores the mode field on every action but new_thread", async () => {
    const output = await routeWith([
      { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", replyText: "好", mode: "goal", confidence: 0.9 },
      { messageIds: ["m1"], action: "new_thread", mode: "chat", confidence: 0.9 },
    ]);
    expect(output.decisions[0]).not.toHaveProperty("mode");
    expect(output.decisions[1]).toMatchObject({ mode: "chat" });
  });

  it("tells the model what mode is for", () => {
    const prompt = buildFlowRouterMessages(input)[0]!.content as string;
    expect(prompt).toContain("mode：仅 new_thread 可选，chat | goal | super");
  });

  it("shows bounded file routing metadata without sending asset references", () => {
    const files = Array.from({ length: 15 }, (_, i) => ({
      assetId: `secret_asset_${i}`, name: `file${i}` + "名".repeat(300), mediaType: "image/png", size: 2048,
    }));
    const [, user] = buildFlowRouterMessages({ ...input, batch: [{ ...input.batch[0]!, attachments: files }] });
    const content = user!.content as string;
    const data = JSON.parse(content.split("\n")[1]!);
    expect(data.batch[0].attachments).toHaveLength(10);
    expect(data.batch[0].attachments[0]).toMatchObject({ mediaType: "image/png", size: 2048 });
    expect(data.batch[0].attachments[0].name.length).toBeLessThan(100);
    expect(content).not.toContain("secret_asset");
  });

  it("gives the router responder-only examples when members speak for themselves", () => {
    const memberPrompt = buildFlowRouterMessages({ ...input, memberAgent: true })[0]!.content as string;
    const legacyPrompt = buildFlowRouterMessages(input)[0]!.content as string;
    expect(memberPrompt).toContain("由成员自己写给用户的回复");
    expect(memberPrompt).not.toContain('"replyText":');
    expect(legacyPrompt).toContain('"replyText":');
  });

  it("ignores drafted wording in member reply output and keeps it for legacy routing", async () => {
    const raw = { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", owner: "阿澈", replyText: "在", confidence: 0.9 };
    expect((await routeWith([raw], { ...input, memberAgent: true })).decisions[0]).not.toHaveProperty("replyText");
    expect((await routeWith([raw])).decisions[0]).toMatchObject({ replyText: "在" });
  });

  it("keeps the final task constraint in a bounded long-message routing preview", () => {
    const text = "开头" + "略".repeat(16_000) + "最后只处理登录页";
    const [, user] = buildFlowRouterMessages({ ...input, batch: [{ ...input.batch[0]!, text }] });
    const data = JSON.parse((user!.content as string).split("\n")[1]!);
    expect(data.batch[0].text.length).toBeLessThanOrEqual(2_000);
    expect(data.batch[0].text).toMatch(/^开头[\s\S]*\[中段省略；原文会交给成员\][\s\S]*最后只处理登录页$/);
  });
});
