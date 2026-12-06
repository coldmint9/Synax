import { useMemo, useState } from "react";
import type { FlowDirectoryEntry } from "../../../../../packages/contracts/flow";
import { useLocale } from "../../../shared/hooks/useLocale";
import { Badge } from "../../../shared/ui/ui/Display";
import { ItemHighlight, ItemHighlightScope } from "../../../shared/ui/ui/itemHighlight";
import { Menu, MenuAction, MenuButton, MenuItems } from "../../../shared/ui/ui/Menu";
import { useFlowStore } from "../data/flow-store";
import type { FlowChannelSummary, FlowMember } from "../data/flow-types";
import { FlowAvatar, IconInbox, IconPlus, IconSearch, clockOf, initialOf } from "./flow-bits";











export function ChannelList({
  onOpen,
  onCreateContact,
  onOpenContact,
}: {
  onOpen: (channelId: string) => void;
  onCreateContact?: () => void;
  
  onOpenContact?: (agentId: string) => void;
}) {
  const { t } = useLocale();
  const summaries = useFlowStore((s) => s.summaries);
  const activeId = useFlowStore((s) => s.activeChannelId);
  const listState = useFlowStore((s) => s.listState);
  const [query, setQuery] = useState("");
  const directory = useFlowStore((s) => s.directory);
  
  const contactOf = useMemo(() => {
    const out = new Map<string, FlowDirectoryEntry>();
    for (const entry of directory ?? []) if (entry.directChannelId) out.set(entry.directChannelId, entry);
    return out;
  }, [directory]);

  const { directs, chatless } = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = Object.values(summaries)
      .filter((c) => !needle || c.name.toLowerCase().includes(needle) || (c.lastPreview ?? "").toLowerCase().includes(needle))
      .sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? "") || a.name.localeCompare(b.name));
    const people = (directory ?? []).filter(
      (e) => !e.directChannelId && (!needle || e.member.name.toLowerCase().includes(needle) || e.member.role.toLowerCase().includes(needle)),
    );
    return { directs: rows.filter((c) => c.kind === "direct"), chatless: people };
  }, [summaries, directory, query]);

  
  const waiting = useMemo(() => {
    const list = Object.values(summaries).filter((c) => (c.waitingThreads ?? 0) > 0);
    list.sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
    return { total: list.reduce((n, c) => n + (c.waitingThreads ?? 0), 0), first: list[0] };
  }, [summaries]);
  const openAttention = () => {
    if (waiting.first) onOpen(waiting.first.channelId);
    useFlowStore.getState().setDrawer({ open: true, threadId: null, tab: "threads" });
  };

  const rows = directs;
  const empty = listState === "ready" && rows.length === 0 && chatless.length === 0;

  return (
    <>
      { }
      <div className="flow-actions">
        <Menu>
          <MenuButton className="flow-new" aria-label={t("flowNew")} title={t("flowNew")}>
            <IconPlus />
          </MenuButton>
          <MenuItems>
            <MenuAction onClick={() => onCreateContact?.()}><IconPlus />{t("flowCreateContact")}</MenuAction>
          </MenuItems>
        </Menu>
      </div>
      <label className="flow-search">
        <IconSearch />
        <span className="sr">{t("flowSearchPlaceholder")}</span>
        <input type="search" value={query} placeholder={t("flowSearchPlaceholder")} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {waiting.total > 0 && (
        <button type="button" className="flow-attn" onClick={openAttention}>
          <IconInbox />
          <b>{t("flowAttention")}</b>
          <Badge size="sm" tone="warning" className="flow-attn-count">
            {waiting.total > 99 ? "99+" : waiting.total}
          </Badge>
        </button>
      )}
      <div className="flow-list">
        <ItemHighlightScope>
          {rows.map((row) => (
            <ChannelRow
              key={row.channelId}
              row={row}
              active={row.channelId === activeId}
              onOpen={onOpen}
              directMember={row.kind === "direct" ? contactOf.get(row.channelId)?.member : undefined}
            />
          ))}
          {chatless.map(({ member }) => (
            <button key={member.agentId} type="button" className="flow-ch" onClick={() => onOpenContact?.(member.agentId)}>
              <FlowAvatar member={member} />
              <span className="m">
                <span className="t"><b>{member.name}</b></span>
                <span className="p"><span className="pv">{t("flowNoMessagesYet")}</span></span>
              </span>
            </button>
          ))}
        </ItemHighlightScope>
        {empty && (
          <p className="flow-empty">
            {query.trim() ? t("flowSearchNoMatch") : t("flowNoContacts")}
          </p>
        )}
      </div>
    </>
  );
}

function ChannelRow({
  row,
  active,
  onOpen,
  directMember,
}: {
  row: FlowChannelSummary;
  active: boolean;
  onOpen: (channelId: string) => void;
  directMember?: Pick<FlowMember, "hue">;
}) {
  const { t } = useLocale();
  const threadsBusy = row.activeThreads > 0;
  
  
  const busy = (row.runningThreads ?? 0) > 0 || (row.workingMembers ?? 0) > 0;
  const waiting = row.waitingThreads ?? 0;
  const time = row.lastAt ? clockOf(row.lastAt) : "";
  return (
    <button type="button" className="flow-ch" aria-current={active ? "true" : undefined} onClick={() => onOpen(row.channelId)}>
      <ItemHighlight active={active} className="flow-ch-hl" />
      {row.kind === "direct" ? (
        <FlowAvatar member={{ name: row.name, hue: directMember?.hue ?? hueOf(row.channelId) }} busy={busy} />
      ) : (
        <span className={busy ? "gi busy" : "gi"} data-busy={busy ? "" : undefined} aria-hidden="true">{initialOf(row.name, false)}</span>
      )}
      <span className="m">
        <span className="t">
          <b>{row.name}</b>
          {time && <time dateTime={row.lastAt}>{time}</time>}
        </span>
        <span className="p">
          <span className="pv">{row.lastPreview || t("flowNoMessagesYet")}</span>
          {waiting > 0 ? (
            <Badge size="sm" tone="warning">{waiting}</Badge>
          ) : threadsBusy ? (
            <i className="act">{t("flowThreadsActive", { n: row.activeThreads })}</i>
          ) : !active && row.unread > 0 ? (
            <Badge size="sm">{row.unread > 99 ? "99+" : row.unread}</Badge>
          ) : null}
        </span>
      </span>
    </button>
  );
}


function hueOf(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}
