import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { LlmProviderModal } from "./LlmProviderModal";
import {
  createCustomDraft,
  createCcSwitchGatewayDraft,
  createCcSwitchChatGptDraft,
  draftToProviderDef,
  type ApiProviderDraft,
} from "../lib/providerPresets";

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "zh", t: (key: string) => key }),
}));

function setup(overrides: Partial<ApiProviderDraft> = {}) {
  const draft = {
    ...createCustomDraft([]),
    baseUrl: "https://api.example.com/v1",
    apiKey: "demo-key",
    ...overrides,
  };
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const onDiscoverModels = vi.fn().mockResolvedValue({
    models: ["model-a", "model-b"],
  });
  const view = render(
    <LlmProviderModal
      draft={draft}
      onSave={onSave}
      onClose={onClose}
      onDiscoverModels={onDiscoverModels}
    />,
  );
  return {
    ...view,
    draft,
    onSave,
    onClose,
    onDiscoverModels,
    user: userEvent.setup(),
  };
}

async function models(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("combobox", { name: "模型", exact: true }));
  await screen.findByRole("option", { name: "model-a" });
}

describe("provider setup", () => {
  it("saves the managed ChatGPT route with a user-provided gateway token", async () => {
    const { user, onSave, onDiscoverModels } = setup(createCcSwitchChatGptDraft());
    const address = screen.getByRole("textbox", { name: "Gateway 地址" });
    expect(address).toHaveValue("http://127.0.0.1:15721/claude-desktop/v1");
    await user.click(screen.getByRole("button", { name: "保存" }));
    const token = screen.getByLabelText("CC Switch 网关令牌");
    expect(token).toBeInvalid();
    await user.type(token, "test-gateway-token");
    await user.click(screen.getByRole("combobox", { name: "模型", exact: true }));
    expect(onDiscoverModels).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: "test-gateway-token",
      format: "anthropic",
      model: "claude-sonnet-5",
    })));
  });

  it("configures CC Switch as a gateway and allows changing the local port", async () => {
    const { user, onSave, onDiscoverModels } = setup(createCcSwitchGatewayDraft());
    const address = screen.getByRole("textbox", { name: "Gateway 地址" });
    expect(address).toHaveValue("http://127.0.0.1:15721");
    expect(screen.getByLabelText("Gateway API Key")).toHaveValue("PROXY_MANAGED");
    await user.clear(address);
    await user.type(address, "http://127.0.0.1:17777");
    await user.click(screen.getByRole("combobox", { name: "模型", exact: true }));
    expect(onDiscoverModels).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      connectionMode: "gateway",
      baseUrl: "http://127.0.0.1:17777",
      format: "anthropic",
      model: "claude-sonnet-5",
    });
  });

  it("saves the protocol default modalities for a new OpenAI-compatible provider", async () => {
    const { user, onSave } = setup({ model: "model-a", models: ["model-a"] });
    await models(user);
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(draftToProviderDef(onSave.mock.calls[0][0]).models[0]).toMatchObject({
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
    });
  });

  it("shows connection and models together with just close and save", async () => {
    setup();

    expect(await screen.findByRole("heading", { name: "Custom API 1 配置" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "服务地址" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "模型", exact: true })).toBeVisible();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["关闭", "保存"]);
    expect(screen.getByText("高级设置").closest("details")).not.toHaveAttribute("open");
  });

  it("defaults the output limit to empty and saves an explicit supplier cap", async () => {
    const { user, onSave } = setup({ model: "model-a", models: ["model-a"] });
    await user.click(screen.getByText("高级设置"));
    const limit = await screen.findByRole("textbox", { name: "输出上限（tokens）" });
    expect(limit).toHaveValue("");
    await user.type(limit, "65536");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0].maxOutputTokens).toBe("65536");
  });

  it("rejects invalid output limits and lets a saved limit be cleared", async () => {
    const { user, onSave } = setup({ model: "model-a", models: ["model-a"], maxOutputTokens: "8192" });
    await user.click(screen.getByText("高级设置"));
    const limit = await screen.findByRole("textbox", { name: "输出上限（tokens）" });
    await user.clear(limit);
    await user.type(limit, "-1");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(limit).toBeInvalid();
    expect(onSave).not.toHaveBeenCalled();
    await user.clear(limit);
    await user.click(screen.getByRole("button", { name: "保存", exact: true }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0].maxOutputTokens).toBe("");
  });

  it("reassigns the default when deselected and prevents saving an empty selection", async () => {
    const { user, onSave } = setup();
    await models(user);
    await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "model-a" }));
    await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "model-b" }));
    await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "model-a" }));
    expect(screen.queryByRole("combobox", { name: "默认模型" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("listbox")).getByRole("option", { name: "model-b" })).toHaveAttribute("aria-selected", "true");
    await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "model-b" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("模型不能为空")).toBeVisible();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps model capability overrides independent", async () => {
    const { user, onSave } = setup({
      model: "model-a",
      models: ["model-a", "model-b"],
    });
    await user.click(screen.getByText("高级设置"));
    await user.click(
      within(await screen.findByRole("group", { name: "输入能力" })).getByRole("checkbox", { name: "图片" }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: "输入上下文窗口支持 1M" }),
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    
    expect(onSave.mock.calls[0][0].modelMeta["model-a"]).toMatchObject({
      inputModalities: ["text"],
      contextLimit: 1_000_000,
    });
    expect(onSave.mock.calls[0][0].modelMeta["model-b"]).toBeUndefined();
  });
  it("does not persist a new provider before confirmation, even after discovery and selection", async () => {
    const { user, onSave, onClose } = setup();
    expect(screen.queryByText("供应商名称")).not.toBeInTheDocument();
    await models(user);
    expect(screen.getByRole("combobox", { name: "模型", exact: true })).toHaveFocus();
    await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "model-b" }));
    expect(onSave).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      model: "model-b",
      models: ["model-b"],
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("cancels without saving and shows field errors only after an attempt", async () => {
    const { user, onSave, onClose, onDiscoverModels } = setup({
      apiKey: "",
      baseUrl: "",
    });
    expect(screen.queryByText("API Key 不能为空")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("API Key 不能为空")).toBeVisible();
    expect(onDiscoverModels).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("ignores model discovery results from a previous service address", async () => {
    const { user, onDiscoverModels } = setup();
    const previous = Promise.withResolvers<{ models: string[] }>();
    onDiscoverModels.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({ models: ["new-model"] });
    const model = screen.getByRole("combobox", { name: "模型", exact: true });
    await user.click(model);
    expect(onDiscoverModels).toHaveBeenCalledOnce();

    const address = screen.getByRole("textbox", { name: "服务地址" });
    await user.clear(address);
    await user.type(address, "https://new.example.com/v1");
    await user.click(model);
    expect(await screen.findByRole("option", { name: "new-model" })).toBeVisible();
    await act(async () => previous.resolve({ models: ["old-model"] }));
    expect(screen.queryByRole("option", { name: "old-model" })).not.toBeInTheDocument();
  });

  it("supports manual model entry after discovery fails and retries a failed save", async () => {
    const { user, onDiscoverModels, onSave, onClose } = setup();
    onDiscoverModels.mockRejectedValueOnce(new Error("No models endpoint"));
    onSave.mockRejectedValueOnce(new Error("Network unavailable"));
    await user.click(screen.getByRole("combobox", { name: "模型", exact: true }));
    expect(await screen.findByText("获取模型失败，可输入模型 ID。")).toBeVisible();
    await user.type(
      screen.getByRole("combobox", { name: "模型", exact: true }),
      "manual-model{Enter}",
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Network unavailable",
    );
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存", exact: true }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1][0].model).toBe("manual-model");
  });

  it("saves edited connection settings explicitly and preserves the masked key", async () => {
    const { onSave, user } = setup(
      {
        apiKey: "",
        apiKeyMasked: "sk-****",
        model: "model-a",
        models: ["model-a"],
      },
    );
    fireEvent.change(screen.getByRole("textbox", { name: "服务地址" }), {
      target: { value: "https://new.example.com/v1" },
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText("model-a")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "保存", exact: true }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      baseUrl: "https://new.example.com/v1",
      apiKeyMasked: "sk-****",
    });
  });

  it("preserves default model when adding another manually and saves effort in canonical order", async () => {
    const { user, onSave } = setup({
      model: "model-a",
      models: ["model-a"],
      reasoningEfforts: ["high", "low", "medium", "high"],
    });
    await models(user);
    await user.type(
      screen.getByRole("combobox", { name: "模型", exact: true }),
      "model-c{Enter}",
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toMatchObject({
      model: "model-a",
      models: ["model-a", "model-c"],
      reasoningEfforts: ["low", "medium", "high"],
    });
  });
});
