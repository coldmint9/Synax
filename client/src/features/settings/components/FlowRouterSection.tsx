import { useMemo, useState } from "react";
import { Route } from "@/shared/ui/icons";
import { Select } from "@/shared/ui/ui/Select";
import { Switch } from "@/shared/ui/ui/Toggle";
import {
  FLOW_ROUTER_DEFAULT_MODEL,
  FLOW_ROUTER_DEFAULT_REASONING_EFFORT,
  FLOW_ROUTER_REASONING_EFFORTS,
  flowEntryEnabled,
  flowMemberAgentEnabled,
  type FlowRouterSettings,
} from "../../../../../packages/contracts/flow";
import { useLocale } from "../../../shared/hooks/useLocale";
import type { GlobalConfig, ProviderDef } from "../../../shared/contracts/config";
import { buildAgentModelOptions } from "../../agent-workspace/composer/modelSelection";
import { setFlowEntryEnabled } from "../../flow/flow-entry";
import { modelOptionLabel } from "../lib/providerPresets";
import { FormRow } from "./FormRow";
import { SettingsCard } from "./SettingsCard";

interface Props {
  config: GlobalConfig;
  providers: ProviderDef[];
  onUpdate: (patch: Record<string, unknown>) => Promise<void>;
}

const EFFORT_LABEL: Record<string, { zh: string; en: string }> = {
  none: { zh: "直接路由", en: "Direct" },
  low: { zh: "低", en: "Low" },
  medium: { zh: "中", en: "Medium" },
  high: { zh: "高", en: "High" },
  xhigh: { zh: "极高", en: "Very high" },
  max: { zh: "最高", en: "Max" },
};

interface EditableSettings {
  
  enabled: boolean;
  
  memberAgent: boolean;
  model: string;
  reasoningEffort: NonNullable<FlowRouterSettings["reasoningEffort"]>;
}


function currentSettings(config: GlobalConfig): EditableSettings {
  return {
    enabled: flowEntryEnabled(config.flow),
    memberAgent: flowMemberAgentEnabled(config.flow),
    model: config.flow?.router?.model ?? "",
    reasoningEffort: config.flow?.router?.reasoningEffort ?? FLOW_ROUTER_DEFAULT_REASONING_EFFORT,
  };
}






export function FlowRouterSection({ config, providers, onUpdate }: Props) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const settings = currentSettings(config);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const modelOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const model of buildAgentModelOptions(config, providers).apiModels) {
      const ref = `${model.providerId}/${model.modelId}`;
      if (!seen.has(ref)) seen.set(ref, modelOptionLabel(providers, model.providerId, model.label));
    }
    const auto = zh ? `自动 · ${FLOW_ROUTER_DEFAULT_MODEL}` : `Automatic · ${FLOW_ROUTER_DEFAULT_MODEL}`;
    const options = [{ value: "", label: auto }, ...[...seen].map(([value, label]) => ({ value, label }))];
    
    if (settings.model && !seen.has(settings.model))
      options.push({ value: settings.model, label: `${settings.model} (${zh ? "不可用" : "unavailable"})` });
    return options;
  }, [config, providers, settings.model, zh]);

  const effortOptions = FLOW_ROUTER_REASONING_EFFORTS.map((value) => ({
    value,
    label: zh ? EFFORT_LABEL[value]!.zh : EFFORT_LABEL[value]!.en,
  }));

  const save = async (next: EditableSettings) => {
    setSaving(true);
    setError("");
    try {
      
      await onUpdate({
        flow: {
          enabled: next.enabled,
          memberAgent: next.memberAgent,
          router: {
            model: next.model.trim() ? next.model.trim() : null,
            reasoningEffort: next.reasoningEffort,
          },
        },
      });
      setFlowEntryEnabled(next.enabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard
      title="Flow"
      description={
        zh
          ? "群里的消息由这个模型决定交给谁。默认使用 deepseek-flash 并关闭思考，直接给出分派结果；换更大的模型或打开思考会更准，但每条消息要多等几百毫秒到几秒。"
          : "This model decides who a message belongs to. The default is deepseek-flash with thinking off, which answers directly; a larger model or thinking on is more accurate but adds latency to every message."
      }
      icon={Route}
    >
      <div className="settings-rows">
        <FormRow
          label={zh ? "菜单入口" : "Menu entry"}
          description={
            zh
              ? "开启后工具栏出现「Flow」入口，关闭后入口立即隐去。实验性功能，行为仍会调整。"
              : "Shows the Flow switch in the toolbar; turning it off hides the entry again. Experimental: behaviour can still change."
          }
        >
          <Switch
            size="sm"
            checked={settings.enabled}
            disabled={saving}
            onChange={(value) => void save({ ...settings, enabled: value })}
            aria-label={zh ? "启用 Flow" : "Enable Flow"}
          />
        </FormRow>
      </div>
      {settings.enabled && (
        <>
          <div className="settings-rows">
            <FormRow
              label={zh ? "成员智能体" : "Member agents"}
              description={
                zh
                  ? "开启后成员按自己的职责思考和回复，开事项、交付、交接都由成员完成，群里不再转贴会话原文。关闭时与现在完全一致。"
                  : "Members think and reply within their own duty, and start, deliver and hand over work themselves; session text is no longer reposted to the group. Off behaves exactly as today."
              }
            >
              <Switch
                size="sm"
                checked={settings.memberAgent}
                disabled={saving}
                onChange={(value) => void save({ ...settings, memberAgent: value })}
                aria-label={zh ? "启用成员智能体" : "Enable member agents"}
              />
            </FormRow>
          </div>
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Select
              label={zh ? "路由模型" : "Router model"}
              value={settings.model}
              disabled={saving}
              onChange={(value) => void save({ ...settings, model: value ?? "" })}
              options={modelOptions}
            />
            <Select
              label={zh ? "思考强度" : "Thinking"}
              value={settings.reasoningEffort}
              disabled={saving}
              onChange={(value) =>
                void save({ ...settings, reasoningEffort: value ?? FLOW_ROUTER_DEFAULT_REASONING_EFFORT })
              }
              options={effortOptions}
            />
          </div>
          {settings.reasoningEffort === "none" && (
            <p className="settings-note">
              {zh ? "不先思考，直接出分派结果。" : "Decides without a thinking step."}
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="settings-note text-destructive">
          {zh ? "保存失败：" : "Could not save: "}
          {error}
        </p>
      )}
    </SettingsCard>
  );
}
