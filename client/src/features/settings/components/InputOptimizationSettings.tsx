import { useState } from "react";
import { WandSparkles } from "@/shared/ui/icons";
import type {
  GlobalConfig,
  UpdateGlobalConfigRequest,
} from "../../../shared/contracts/config";
import { useLocale } from "../../../shared/hooks/useLocale";
import { buildAgentModelOptions } from "../../agent-workspace/composer/modelSelection";
import { modelOptionLabel } from "../lib/providerPresets";
import { SettingsCard } from "./SettingsCard";
import { SettingsSelect } from "./SettingsSelect";
import { FormRow } from "./FormRow";

export function InputOptimizationSettings({
  config,
  onUpdate,
}: {
  config: GlobalConfig;
  onUpdate: (patch: UpdateGlobalConfigRequest) => Promise<void>;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { apiModels } = buildAgentModelOptions(
    config,
    config.providers.filter((provider) => provider.status !== "inactive"),
  );
  const selected = config.inputOptimizationModel || "default";
  const options = [
    {
      key: "default",
      label: zh ? "跟随当前选择的模型" : "Follow currently selected model",
    },
    ...apiModels.map((model) => ({
      key: `${model.providerId}/${model.modelId}`,
      label: modelOptionLabel(
        config.providers,
        model.providerId,
        model.modelId,
      ),
    })),
  ];
  if (
    selected !== "default" &&
    !options.some((option) => option.key === selected)
  )
    options.push({
      key: selected,
      label: `${selected} (${zh ? "当前不可用" : "unavailable"})`,
    });
  const changeModel = async (key: string | null) => {
    if (!key || key === selected || saving) return;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      await onUpdate({ inputOptimizationModel: key === "default" ? "" : key });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsCard
      title={zh ? "辅助模型" : "Auxiliary model"}
      icon={WandSparkles}
      description={
        zh
          ? "输入优化、下一步输入建议、会话标题与记忆整理共用这个模型；留空时使用项目默认模型。"
          : "Input optimization, next-input suggestions, session titles and memory distillation share this model. Leave it empty to use the project's default model."
      }
    >
      <FormRow label={zh ? "LLM 模型" : "LLM model"}>
        <SettingsSelect
          className="w-72 max-w-[50vw]"
          selectedKey={selected}
          onSelectionChange={(key) => void changeModel(key)}
          isDisabled={saving}
          disallowEmptySelection
          aria-label={zh ? "辅助模型" : "Auxiliary model"}
          options={options}
        />
      </FormRow>
      {!apiModels.length && (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          {zh
            ? "请先在 LLM Provider 中配置可用模型。"
            : "Configure an available model under LLM Provider first."}
        </p>
      )}
      {error && (
        <p role="alert" className="px-4 pb-3 text-xs text-danger">
          {error}
        </p>
      )}
      {(saving || saved) && (
        <p role="status" className="px-4 pb-3 text-xs text-muted-foreground">
          {saving ? (zh ? "保存中…" : "Saving…") : zh ? "已保存" : "Saved"}
        </p>
      )}
    </SettingsCard>
  );
}
