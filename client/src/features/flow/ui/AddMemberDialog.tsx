







import { useMemo, useState } from "react";
import { Button } from "@/shared/ui/ui/Button";
import { Badge } from "@/shared/ui/ui/Display";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/ui/Dialog";
import { flowMemberPermissionTier, isCollaborationFlowChannelKind, type FlowMember } from "../../../../../packages/contracts/flow";
import { useLocale } from "../../../shared/hooks/useLocale";
import { joinFlowMember } from "../data/flow-directory";
import { useFlowStore } from "../data/flow-store";
import { FlowAvatar, IconPlus } from "./flow-bits";

const EMPTY_MEMBERS: readonly FlowMember[] = Object.freeze([]);

export function AddMemberDialog({
  open,
  channelId,
  onClose,
  onHire,
}: {
  open: boolean;
  channelId: string;
  onClose: () => void;
  
  onHire: () => void;
}) {
  const { t } = useLocale();
  const members = useFlowStore((s) => s.channels[channelId]?.members ?? EMPTY_MEMBERS);
  const cap = useFlowStore((s) => s.channels[channelId]?.channel?.memberCap ?? 0);
  const name = useFlowStore((s) => s.channels[channelId]?.channel?.name ?? "");
  const directory = useFlowStore((s) => s.directory);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bench = useMemo(() => {
    const here = new Set(members.map((m) => m.agentId));
    return (directory ?? []).filter((entry) => !here.has(entry.member.agentId));
  }, [directory, members]);
  const full = cap > 0 && members.length >= cap;

  const add = async (agentId: string) => {
    setBusy(agentId);
    setError(null);
    try {
      await joinFlowMember(channelId, agentId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onClose={onClose}>
      <DialogContent size="lg" className="flow-flow">
          <DialogHeader>
            <DialogTitle>{t("flowAddMemberTitle", { name })}</DialogTitle>
            <small>{t("flowCapTitle")} · {members.length}/{cap || members.length}</small>
          </DialogHeader>
          <DialogBody className="flow-recruit">
            {error && <p role="alert" className="flow-ms-err">{error}</p>}
            {full && <p className="flow-ms-note">{t("flowMemberFull")}</p>}
            <div className="flow-tpl">
              <button type="button" className="hire" disabled={full || busy !== null} onClick={onHire}>
                <span className="x"><IconPlus /><b>{t("flowMemberNew")}</b></span>
              </button>
              {bench.map((entry) => {
                const tier = flowMemberPermissionTier(entry.member);
                const groups = entry.channels.filter((c) => isCollaborationFlowChannelKind(c.kind)).map((c) => c.name);
                return (
                  <button
                    key={entry.member.agentId}
                    type="button"
                    aria-label={`${t("flowMemberAdd")} · ${entry.member.name}`}
                    disabled={full || busy !== null}
                    onClick={() => void add(entry.member.agentId)}
                  >
                    <span className="x">
                      <FlowAvatar member={entry.member} size="sm" />
                      <b>{entry.member.name}</b>
                    </span>
                    {groups.length > 0 && <span className="y" title={groups.join("、")}>{groups.join("、")}</span>}
                    <Badge size="sm" tone={tier === "auto" ? "warning" : "success"}>
                      {tier === "auto" ? t("flowPermissionAuto") : t("flowPermissionFree")}
                    </Badge>
                    <IconPlus />
                  </button>
                );
              })}
            </div>
          </DialogBody>
          <DialogFooter>
            <span className="sp" />
            <Button onClick={onClose}>{t("flowDone")}</Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
