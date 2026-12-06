import { useMemo } from "react";
import { useLocale } from "../../../shared/hooks/useLocale";
import { Popover, PopoverButton, PopoverPanel } from "../../../shared/ui/ui/Popover";
import { useFlowStore } from "../data/flow-store";
import { FlowAvatar } from "./flow-bits";
import { useFlowActions } from "./flow-actions";
import type { FlowDirectoryEntry } from "../../../../../packages/contracts/flow";

const indexes = new WeakMap<FlowDirectoryEntry[], Map<string, FlowDirectoryEntry["member"]>>();
function directoryIndex(entries: FlowDirectoryEntry[]) {
  let index = indexes.get(entries);
  if (!index) {
    index = new Map(entries.map(entry => [entry.member.agentId, entry.member]));
    indexes.set(entries, index);
  }
  return index;
}

export function usePeerFace(id: string) {
  const member = useFlowStore(s => (s.directory && directoryIndex(s.directory).get(id))
    ?? (s.activeChannelId ? s.channels[s.activeChannelId]?.people[id] : undefined) ?? undefined);
  return useMemo(() => member ?? { agentId: id, name: id, hue: 250 }, [member, id]);
}

function PeerFace({ id }: { id: string }) {
  const member = usePeerFace(id);
  return <FlowAvatar member={member} size="xs" />;
}

function PeerButton({ id, close }: { id: string; close?: () => void }) {
  const member = usePeerFace(id);
  const { openPeer } = useFlowActions();
  return <button type="button" className="flow-peer-link" title={member.name} onClick={() => { close?.(); openPeer?.(id); }}>
    <FlowAvatar member={member} size="xs" /><span>{member.name}</span>
  </button>;
}

export function PeerReceiptRow({ direction, ids }: { direction: "sent" | "received"; ids: string[] }) {
  const { t } = useLocale();
  return <div className="flow-peer-receipt">
    <span>{t(direction === "sent" ? "flowPeerSent" : "flowPeerReceived")}</span>
    {ids.length === 1 ? <PeerButton id={ids[0]} /> : <Popover>{({ close }) => <>
      <PopoverButton className="flow-peer-link">
        <span className="flow-peer-stack">{ids.slice(0, 3).map(id => <PeerFace key={id} id={id} />)}</span>
        {t("flowPeerCount", { n: ids.length })}
      </PopoverButton>
      <PopoverPanel className="flow-peer-picker">{ids.map(id => <PeerButton key={id} id={id} close={close} />)}</PopoverPanel>
    </>}</Popover>}
  </div>;
}
