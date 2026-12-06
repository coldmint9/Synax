import { useState } from "react";
import { ArrowRight } from "@/shared/ui/icons";
import { Brain } from "lucide-react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { Button } from "@/shared/ui/ui/Button";
import { Switch } from "@/shared/ui/ui/Toggle";
import { useLocale } from "../../../shared/hooks/useLocale";
import type {
  GlobalConfig,
  UpdateGlobalConfigRequest,
} from "../../../shared/contracts/config";
import { FormRow } from "./FormRow";
import { SettingsCard } from "./SettingsCard";





export function MemorySettings({
  config,
  onUpdate,
}: {
  config: GlobalConfig;
  onUpdate: (patch: UpdateGlobalConfigRequest) => Promise<void>;
}) {
  const { locale, t } = useLocale();
  const inRouter = useInRouterContext();
  const zh = locale === "zh";
  const enabled = config.memoryEnabled ?? true;
  const profilesEnabled = config.memoryProfilesEnabled ?? false;
  const correctionsEnabled = config.memoryCorrectionsEnabled ?? false;
  const [saving, setSaving] = useState(false);

  const update = async (patch: UpdateGlobalConfigRequest) => {
    setSaving(true);
    try {
      await onUpdate(patch);
    } catch (error) {
      console.error("[MemorySettings] toggle failed", error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard
      title={zh ? "本地记忆" : "Local memory"}
      description={
        zh
          ? "从历史决策和约定中检索相关记录，随下一步提示一起带入。关闭后不再检索，也不会新增记录。"
          : "Relevant records from earlier decisions are added to the next prompt. Turning it off stops retrieval and stops new records."
      }
      icon={Brain}
      trailing={
        inRouter ? <OpenMemoryButton label={t("memoryPageOpen")} /> : undefined
      }
    >
      <div className="settings-rows">
        <FormRow
          label={zh ? "启用本地记忆" : "Enable local memory"}
          description={
            zh
              ? "保存在本机，只对当前用户生效。"
              : "Stored on this machine and used only for your account."
          }
        >
          <Switch
            size="sm"
            checked={enabled}
            disabled={saving}
            onChange={(next) => void update({ memoryEnabled: next })}
            aria-label={zh ? "启用本地记忆" : "Enable local memory"}
          />
        </FormRow>
        <FormRow
          label={zh ? "用户与项目画像" : "User and project profiles"}
          description={
            zh
              ? "把用户偏好与项目简报常驻到下一步提示。"
              : "Keep the user profile and project brief in the next prompt."
          }
        >
          <Switch
            size="sm"
            checked={profilesEnabled}
            disabled={saving || !enabled}
            onChange={(next) => void update({ memoryProfilesEnabled: next })}
            aria-label={zh ? "启用用户与项目画像" : "Enable user and project profiles"}
          />
        </FormRow>
        <FormRow
          label={zh ? "纠错回路" : "Correction loop"}
          description={
            zh
              ? "被纠正后记下原因，并在同类动作前检查。"
              : "Record why a correction happened and check before repeating the action."
          }
        >
          <Switch
            size="sm"
            checked={correctionsEnabled}
            disabled={saving || !enabled}
            onChange={(next) => void update({ memoryCorrectionsEnabled: next })}
            aria-label={zh ? "启用纠错回路" : "Enable the correction loop"}
          />
        </FormRow>
      </div>
    </SettingsCard>
  );
}


function OpenMemoryButton({ label }: { label: string }) {
  const navigate = useNavigate();
  return (
    <Button size="sm" variant="secondary" onClick={() => navigate("/memory")}>
      <ArrowRight size={13} aria-hidden="true" />
      {label}
    </Button>
  );
}
