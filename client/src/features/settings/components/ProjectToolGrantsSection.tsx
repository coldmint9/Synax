import { useCallback, useState } from "react";
import { Button } from "@/shared/ui/ui/Button";
import { ShieldCheck } from "@/shared/ui/icons";
import {
  agentRuntimeApi,
  type ProjectToolGrant,
} from "../../../adapters/transport/agentRuntime";
import { useLocale } from "../../../shared/hooks/useLocale";
import { SettingsCard } from "./SettingsCard";

export function ProjectToolGrantsSection({ projectId }: { projectId: string }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const [items, setItems] = useState<ProjectToolGrant[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setItems((await agentRuntimeApi.listProjectToolGrants(projectId)).items);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [projectId]);
  
  
  
  const attachList = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      void load();
    },
    [load],
  );

  async function revoke(toolId: string) {
    setBusy(toolId);
    try {
      await agentRuntimeApi.revokeProjectToolGrant(projectId, toolId);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <SettingsCard
      title={zh ? "始终允许的工具" : "Always-allowed tools"}
      descriptionMode="inline"
      description={zh ? "仅对本项目有效；撤销不会停止已经启动的操作。" : "Only for this project. Revoking does not stop running operations."}
      icon={ShieldCheck}
    >
      <div ref={attachList}>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {items.some((item) => item.toolId === "bash") && (
          <p className="text-sm text-warning">
            {zh ? "bash 仅对下列命令免审；其他命令仍会请求审批，网络与项目外路径始终确认。" :
              "bash skips approval only for the commands listed below. Everything else still asks, and network or external paths always confirm."}
          </p>
        )}
        {items.length === 0 ? (
          <p className="settings-note">{zh ? "暂无项目工具授权。" : "No project tool approvals."}</p>
        ) : (
          <ul className="space-y-2">
            {items.map((grant) => {
              const scope = grant.patterns ?? [];
              return (
                <li key={grant.toolId} className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-mono">{grant.toolId}</p>
                    <p className="truncate text-xs text-muted-foreground font-mono">
                      {scope.length > 0
                        ? scope.join("  ")
                        : zh ? "未记录范围（已失效）" : "No recorded scope (inactive)"}
                    </p>
                  </div>
                  <Button size="sm" variant="danger-soft" disabled={busy !== null}
                    onClick={() => void revoke(grant.toolId)}
                    aria-label={`${zh ? "撤销" : "Revoke"} ${grant.toolId}`}>
                    {zh ? "撤销" : "Revoke"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}
