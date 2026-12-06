import { useMemo, useRef, useState } from "react";
import { ChevronRight } from "@/shared/ui/icons";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from "@/shared/ui/ui/Dialog";
import {
  Description,
  Field,
  FieldError,
  Input,
  Label,
} from "@/shared/ui/ui/Field";
import { Button } from "@/shared/ui/ui/Button";
import { Checkbox } from "@/shared/ui/ui/Toggle";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import {
  ALL_REASONING_EFFORTS,
  API_FORMAT_OPTIONS,
  CC_SWITCH_GATEWAY_ID,
  CC_SWITCH_CHATGPT_GATEWAY_ID,
  CC_SWITCH_GATEWAY_KEY,
  CC_SWITCH_GATEWAY_URL,
  REASONING_EFFORT_LABELS,
  applyProtocolDefaults,
  configuredModelList,
  mergeModelOptions,
  parseReasoningEfforts,
  selectDefaultModel,
  type ApiProviderDraft,
  type ModelMeta,
} from "../lib/providerPresets";
import { validateProviderDraft } from "../lib/validation";
import { useLocale } from "../../../shared/hooks/useLocale";
import { SettingsSelect } from "./SettingsSelect";
import { ProviderModelCapabilities } from "./ProviderModelCapabilities";
import { ProviderModelPicker } from "./ProviderModelPicker";
import type { ApiFormat } from "../../../shared/contracts/config";

type DiscoveredModels = {
  models: string[];
  metadata?: Record<string, ModelMeta>;
};
type Discovery =
  | { status: "idle" | "loading" | "failed" }
  | { status: "ready"; result: DiscoveredModels };

interface LlmProviderModalProps {
  draft: ApiProviderDraft;
  onClose: () => void;
  onSave: (draft: ApiProviderDraft) => Promise<void>;
  onDiscoverModels: (draft: ApiProviderDraft) => Promise<DiscoveredModels>;
}

export function LlmProviderModal({
  draft: initialDraft,
  onClose,
  onSave,
  onDiscoverModels,
}: LlmProviderModalProps) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const ccSwitchChatGpt = initialDraft.id === CC_SWITCH_CHATGPT_GATEWAY_ID;
  const [draft, setDraft] = useState<ApiProviderDraft>(() => ({
    ...initialDraft,
    reasoningEfforts: parseReasoningEfforts(initialDraft.reasoningEfforts),
  }));
  const [advanced, setAdvanced] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [discovery, setDiscovery] = useState<Discovery>({ status: "idle" });
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const discoveryRequest = useRef<symbol | null>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const outputLimitRef = useRef<HTMLInputElement>(null);
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const { models, model } = draft;
  const configuredModels = useMemo(
    () => configuredModelList({ models, model }),
    [models, model],
  );
  const discovered =
    discovery.status === "ready" ? discovery.result : undefined;
  const candidates = useMemo(
    () => mergeModelOptions(draft.modelOptions, discovered?.models),
    [draft.modelOptions, discovered],
  );
  const errors = useMemo(() => validateProviderDraft(draft), [draft]);
  const fieldError = (field: string) =>
    attempted
      ? errors.find((error) => error.field === field)?.message
      : undefined;
  const usingGateway = draft.connectionMode === "gateway";
  const title = `${draft.label.trim() || initialDraft.label} ${zh ? "配置" : "settings"}`;

  function changeConnection(patch: Partial<ApiProviderDraft>) {
    discoveryRequest.current = null;
    setDiscovery({ status: "idle" });
    setDraft((current) => ({ ...current, ...patch }));
  }

  async function discover() {
    if (
      discoveryRequest.current ||
      discovery.status === "ready" ||
      savingRef.current
    )
      return;
    if (draft.id === CC_SWITCH_GATEWAY_ID || ccSwitchChatGpt) return;
    if (errors.some(({ field }) => field === "apiKey" || field === "baseUrl"))
      return;
    setDiscovery({ status: "loading" });
    const request = Symbol();
    discoveryRequest.current = request;
    try {
      const result = await onDiscoverModels(draft);
      if (discoveryRequest.current === request)
        setDiscovery({ status: "ready", result });
    } catch {
      if (discoveryRequest.current === request)
        setDiscovery({ status: "failed" });
    } finally {
      if (discoveryRequest.current === request) discoveryRequest.current = null;
    }
  }

  function changeModels(nextModels: string[]) {
    setDraft((current) => {
      const next = {
        ...current,
        models: nextModels,
        model: nextModels.includes(current.model)
          ? current.model
          : (nextModels[0] ?? ""),
      };
      
      const options = mergeModelOptions(current.modelOptions, nextModels);
      const metadata = { ...current.modelMeta };
      for (const id of nextModels) {
        const found = discovered?.metadata?.[id];
        if (found && !metadata[id]) metadata[id] = found;
      }
      return { ...next, modelOptions: options, modelMeta: metadata };
    });
  }

  function close() {
    if (!savingRef.current) onClose();
  }

  async function save() {
    if (savingRef.current) return;
    setAttempted(true);
    setSubmitError(null);
    if (errors.length) {
      if (errors.some(({ field }) => field === "baseUrl"))
        addressRef.current?.focus();
      else if (errors.some(({ field }) => field === "apiKey"))
        keyRef.current?.focus();
      else if (errors.some(({ field }) => field === "maxOutputTokens")) {
        if (advancedRef.current) advancedRef.current.open = true;
        outputLimitRef.current?.focus();
      } else if (!draft.model) modelRef.current?.focus();
      else if (advancedRef.current) advancedRef.current.open = true;
      return;
    }
    savingRef.current = true;
    setSubmitting(true);
    try {
      await onSave(draft);
      onClose();
    } catch (error) {
      setSubmitError(
        error instanceof Error
          ? error.message
          : zh
            ? "保存失败，请重试"
            : "Could not save. Please retry.",
      );
    } finally {
      savingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Dialog open dismissible={false} onClose={close}>
      <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogBody className="px-1 -mx-1">
            <fieldset
              disabled={submitting}
              className="min-w-0 space-y-4 disabled:opacity-70"
            >
              <div
                className={"grid gap-4 sm:grid-cols-2"}
              >
                  <Field invalid={!!fieldError("baseUrl")}>
                    <Label>
                      {usingGateway
                        ? zh
                          ? "Gateway 地址"
                          : "Gateway URL"
                        : zh
                          ? "服务地址"
                          : "Service URL"}
                    </Label>
                    <Input
                      ref={addressRef}
                      autoFocus
                      type="url"
                      value={draft.baseUrl}
                      placeholder={
                        usingGateway
                          ? CC_SWITCH_GATEWAY_URL
                          : "https://api.example.com/v1"
                      }
                      onChange={(event) =>
                        changeConnection({ baseUrl: event.currentTarget.value })
                      }
                    />
                    {fieldError("baseUrl") && (
                      <FieldError>{fieldError("baseUrl")}</FieldError>
                    )}
                  </Field>
                <Field invalid={!!fieldError("apiKey")}>
                  <Label>
                    {ccSwitchChatGpt
                      ? zh
                        ? "CC Switch 网关令牌"
                        : "CC Switch gateway token"
                      : usingGateway
                        ? "Gateway API Key"
                        : "API Key"}
                  </Label>
                  <Input
                    ref={keyRef}
                    type="password"
                    autoComplete="off"
                    value={draft.apiKey}
                    placeholder={draft.apiKeyMasked || "sk-…"}
                    aria-description={
                      draft.apiKeyMasked
                        ? zh
                          ? "留空以保留已保存的密钥。"
                          : "Leave blank to keep the saved key."
                        : undefined
                    }
                    onChange={(event) =>
                      changeConnection({ apiKey: event.currentTarget.value })
                    }
                  />
                  {fieldError("apiKey") && (
                    <FieldError>{fieldError("apiKey")}</FieldError>
                  )}
                  {ccSwitchChatGpt &&
                    !draft.apiKeyMasked &&
                    !fieldError("apiKey") && (
                      <Description>
                        {zh
                          ? "来自 CC Switch 的 Claude Desktop 模型映射。"
                          : "From Claude Desktop model mapping in CC Switch."}
                      </Description>
                    )}
                </Field>
              </div>
              <ProviderModelPicker
                models={configuredModels}
                candidates={candidates}
                defaultModel={model}
                discovery={discovery.status}
                error={fieldError("model")}
                inputRef={modelRef}
                zh={zh}
                onDiscover={() => void discover()}
                onChange={changeModels}
                onDefaultChange={(id) =>
                  setDraft((current) => selectDefaultModel(current, id))
                }
              />
              <details
                ref={advancedRef}
                onToggle={(event) => setAdvanced(event.currentTarget.open)}
                className="group border-t border-border pt-3"
              >
                <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                  <ChevronRight
                    size={14}
                    aria-hidden="true"
                    className="text-muted-foreground group-open:rotate-90"
                  />
                  {zh ? "高级设置" : "Advanced settings"}
                </summary>
                {advanced && (
                  <div className="space-y-4 pt-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field>
                        <Label>{zh ? "显示名称" : "Display name"}</Label>
                        <Input
                          value={draft.label}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              label: event.currentTarget.value,
                            })
                          }
                        />
                      </Field>
                      {!ccSwitchChatGpt && (
                        <SettingsSelect
                          label={zh ? "连接方式" : "Connection"}
                          selectedKey={draft.connectionMode ?? "direct"}
                          options={[
                            { key: "direct", label: zh ? "直连" : "Direct" },
                            { key: "gateway", label: "Gateway" },
                          ]}
                          onSelectionChange={(value) => {
                            if (value === "gateway") {
                              changeConnection({
                                connectionMode: "gateway",
                                format: "anthropic",
                                baseUrl: CC_SWITCH_GATEWAY_URL,
                                apiKey: CC_SWITCH_GATEWAY_KEY,
                                apiKeyMasked: "",
                              });
                            } else if (value === "direct") {
                              changeConnection({
                                connectionMode: "direct",
                                baseUrl:
                                  draft.baseUrl === CC_SWITCH_GATEWAY_URL
                                    ? ""
                                    : draft.baseUrl,
                                apiKey:
                                  draft.apiKey === CC_SWITCH_GATEWAY_KEY
                                    ? ""
                                    : draft.apiKey,
                                apiKeyMasked: usingGateway
                                  ? ""
                                  : draft.apiKeyMasked,
                              });
                            }
                          }}
                        />
                      )}
                      {!ccSwitchChatGpt && (
                        <div className="space-y-2">
                          <SettingsSelect
                            label={zh ? "API 协议" : "API protocol"}
                            selectedKey={draft.format}
                            options={API_FORMAT_OPTIONS}
                            onSelectionChange={(value) => {
                              if (value)
                                changeConnection(
                                  applyProtocolDefaults(
                                    draft,
                                    value as ApiFormat,
                                  ),
                                );
                            }}
                          />
                          {draft.format === "jev" && (
                            <Description>
                              {zh
                                ? "OpenRouter 使用 https://openrouter.ai/api 和 System One 模型（如 jev-latest）。"
                                : "For OpenRouter, use https://openrouter.ai/api and a System One model such as jev-latest."}
                            </Description>
                          )}
                        </div>
                      )}
                      <Field invalid={!!fieldError("maxOutputTokens")}>
                        <Label>
                          {zh ? "输出上限（tokens）" : "Output limit (tokens)"}
                        </Label>
                        <Input
                          ref={outputLimitRef}
                          autoFocus={!!fieldError("maxOutputTokens")}
                          inputMode="numeric"
                          value={draft.maxOutputTokens ?? ""}
                          placeholder={zh ? "上游默认值" : "Provider default"}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              maxOutputTokens: event.currentTarget.value,
                            })
                          }
                        />
                        {fieldError("maxOutputTokens") && (
                          <FieldError>
                            {fieldError("maxOutputTokens")}
                          </FieldError>
                        )}
                      </Field>
                    </div>
                    <ProviderModelCapabilities
                      draft={draft}
                      onChange={setDraft}
                      zh={zh}
                    />
                    <fieldset className="space-y-2">
                      <legend
                        className="mb-1 text-xs font-medium"
                        title={
                          zh
                            ? "留空允许全部档位"
                            : "Leave empty to allow all levels"
                        }
                      >
                        {zh ? "允许的思考强度" : "Allowed reasoning efforts"}
                      </legend>
                      <div className="flex flex-wrap gap-3">
                        {ALL_REASONING_EFFORTS.map((effort) => (
                          <Field
                            key={effort}
                            className="!flex items-center gap-2"
                          >
                            <Checkbox
                              checked={draft.reasoningEfforts.includes(effort)}
                              onChange={(checked) =>
                                setDraft((current) => ({
                                  ...current,
                                  reasoningEfforts: parseReasoningEfforts(
                                    checked
                                      ? [...current.reasoningEfforts, effort]
                                      : current.reasoningEfforts.filter(
                                          (value) => value !== effort,
                                        ),
                                  ),
                                }))
                              }
                            />
                            <Label className="cursor-pointer">
                              {zh ? REASONING_EFFORT_LABELS[effort] : effort}
                            </Label>
                          </Field>
                        ))}
                      </div>
                    </fieldset>
                  </div>
                )}
              </details>
              {submitError && <FieldError>{submitError}</FieldError>}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" disabled={submitting} onClick={close}>
              {zh ? "关闭" : "Close"}
            </Button>
            <Button
              variant="primary"
              disabled={submitting}
              onClick={() => void save()}
            >
              {submitting && <LoadingIcon size={14} />}
              {zh ? "保存" : "Save"}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
