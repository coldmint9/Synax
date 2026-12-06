import { Pin, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { flowApi } from "../../../adapters/transport/flow";
import { isCollaborationFlowChannelKind } from "../../../../../packages/contracts/flow";
import type { FlowDirectoryEntry } from "../../../../../packages/contracts/flow";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useOptionalContextMenu } from "../../../shared/ui/context-menu/ContextMenuProvider";
import { Button } from "@/shared/ui/ui/Button";
import { Badge } from "@/shared/ui/ui/Display";
import {
  Dialog,
  DialogBody,
  DialogCloseButton,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/ui/Dialog";
import { Field, Input, Label } from "@/shared/ui/ui/Field";
import { RAIL_LEVEL_STORAGE_KEYS, WorkbenchRailLevel } from "../../agent-workspace/WorkbenchRailLevel";
import {
  deleteFlowMember,
  openFlowDirect,
  saveFlowMember,
} from "../data/flow-directory";
import { setFlowPinned, useFlowPins } from "../data/flow-pins";
import { useFlowStore } from "../data/flow-store";
import type {
  FlowChannelSummary,
  FlowMember,
} from "../data/flow-types";
import { openWorkbenchFlowChannel } from "../attach/open-workbench-channel";
import { ClearHistoryDialog } from "./ClearHistoryDialog";
import { FlowAvatar } from "./flow-bits";
import { MemberSettings } from "./MemberSettings";
import "./flow.css";

interface Props {
  defaultProjectId: string;
  activeChannelId: string | null;
}

interface BotRow {
  agentId: string;
  name: string;
  member?: Pick<FlowMember, "name" | "hue" | "role">;
  channel?: FlowChannelSummary;
  
  entry?: FlowDirectoryEntry;
}

function botPinKey(bot: BotRow): string {
  return `agent:${bot.agentId}`;
}

function pinnedFirst<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  pinned: ReadonlySet<string>,
): T[] {
  if (pinned.size === 0) return [...rows];
  const kept = rows.filter((row) => pinned.has(keyOf(row)));
  if (kept.length === 0) return [...rows];
  return [...kept, ...rows.filter((row) => !pinned.has(keyOf(row)))];
}


function applyChannelName(channelId: string, name: string): void {
  const store = useFlowStore.getState();
  const summary = store.summaries[channelId];
  if (summary && summary.name !== name) store.upsertSummary({ ...summary, name });
  const directory = store.directory;
  if (
    directory?.some((entry) =>
      entry.channels.some((channel) => channel.channelId === channelId && channel.name !== name),
    )
  ) {
    store.setDirectory(
      directory.map((entry) => ({
        ...entry,
        channels: entry.channels.map((channel) =>
          channel.channelId === channelId ? { ...channel, name } : channel,
        ),
      })),
    );
  }
  store.updateChannel(channelId, (state) =>
    !state.channel || state.channel.name === name
      ? state
      : { ...state, channel: { ...state.channel, name } },
  );
}










export function WorkbenchFlowDirectory({
  defaultProjectId,
  activeChannelId,
}: Props) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const location = useLocation();
  const summaries = useFlowStore((state) => state.summaries);
  const directory = useFlowStore((state) => state.directory);
  
  const pins = useFlowPins();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [rename, setRename] = useState<
    { kind: "group" | "bot"; id: string; name: string; channelId?: string } | null
  >(null);
  const [removal, setRemoval] = useState<
    | { kind: "group"; id: string; name: string; activeThreads: number }
    | { kind: "bot"; id: string; name: string; channelId?: string; groups: number }
    | null
  >(null);
  
  const [clearing, setClearing] = useState<{ channelId: string; name: string } | null>(null);

  const { bots } = useMemo(() => {
    const rows = Object.values(summaries).sort(
      (a, b) =>
        (b.lastAt ?? "").localeCompare(a.lastAt ?? "") ||
        a.name.localeCompare(b.name),
    );
    const directs = new Map(
      rows.filter((row) => row.kind === "direct").map((row) => [row.channelId, row]),
    );
    const bots: BotRow[] = [];
    const listed = new Set<string>();
    for (const entry of directory ?? []) {
      const channel = entry.directChannelId
        ? directs.get(entry.directChannelId)
        : undefined;
      if (entry.directChannelId) listed.add(entry.directChannelId);
      bots.push({
        agentId: entry.member.agentId,
        name: entry.member.name,
        member: entry.member,
        channel,
        entry,
      });
    }
    for (const channel of directs.values()) {
      if (listed.has(channel.channelId)) continue;
      bots.push({
        agentId: channel.channelId,
        name: channel.name,
        channel,
      });
    }
    bots.sort((a, b) => a.name.localeCompare(b.name));
    return { bots: pinnedFirst(bots, botPinKey, pins) };
  }, [summaries, directory, pins]);
  const totalUnread = Object.values(summaries).reduce(
    (total, channel) => channel.channelId === activeChannelId ? total : total + channel.unread,
    0,
  );

  const openChannel = (channelId: string) => {
    openWorkbenchFlowChannel(navigate, channelId, location.search);
  };

  const openBot = (bot: BotRow) => {
    if (bot.channel) {
      openChannel(bot.channel.channelId);
      return;
    }
    
    
    void openFlowDirect(bot.agentId, defaultProjectId || null).then(openChannel, () => undefined);
  };

  const requestRemoveBot = (bot: BotRow) => {
    setRemoval({
      kind: "bot",
      id: bot.agentId,
      name: bot.name,
      channelId: bot.channel?.channelId,
      groups: bot.entry?.channels.filter((channel) => isCollaborationFlowChannelKind(channel.kind)).length ?? 0,
    });
  };

  return (
    <>
      <WorkbenchRailLevel
        label={t("workbenchFlowBots")}
        storageKey={RAIL_LEVEL_STORAGE_KEYS.flowBots}
        testId="flow-bots-section"
        collapsedIndicator={totalUnread > 0 ? <UnreadBadge count={totalUnread} /> : undefined}
      >
        <div className="workspace-sidebar__level-rows">
          <div className="flow-bot-rows">
            {bots.map((bot) => (
              <FlowDirectoryRow
                key={bot.agentId}
                bot={bot}
                selected={bot.channel?.channelId === activeChannelId}
                unread={bot.channel?.unread ?? 0}
                onOpen={() => openBot(bot)}
                onRename={() =>
                  setRename({
                    kind: "bot",
                    id: bot.agentId,
                    name: bot.name,
                    channelId: bot.channel?.channelId,
                  })
                }
                onDelete={() => requestRemoveBot(bot)}
                {...(bot.channel
                  ? { onClear: () => setClearing({ channelId: bot.channel!.channelId, name: bot.name }) }
                  : {})}
              />
            ))}
          </div>
          <div className="workspace-sidebar__level-actions">
            <button
              type="button"
              className="workspace-sidebar__level-item workspace-sidebar__level-item--invite"
              onClick={() => setInviteOpen(true)}
            >
              <Plus size={12} aria-hidden="true" className="workspace-sidebar__level-mark" />
              <span className="workspace-sidebar__level-name">{t("workbenchInviteBot")}</span>
            </button>
          </div>
        </div>
      </WorkbenchRailLevel>

      <MemberSettings
        open={inviteOpen}
        initialAgentId={null}
        onClose={() => setInviteOpen(false)}
        onCreated={(_member, directChannelId) => {
          setInviteOpen(false);
          openChannel(directChannelId);
        }}
      />

      {rename ? (
        <RenameDialog
          key={`${rename.kind}:${rename.id}`}
          target={rename}
          onClose={() => setRename(null)}
        />
      ) : null}

      {removal ? (
        <RemoveDialog
          key={`${removal.kind}:${removal.id}`}
          target={removal}
          onClose={() => setRemoval(null)}
        />
      ) : null}

      {clearing ? (
        <ClearHistoryDialog
          key={clearing.channelId}
          channelId={clearing.channelId}
          name={clearing.name}
          onClose={() => setClearing(null)}
        />
      ) : null}
    </>
  );
}





function FlowDirectoryRow({
  bot,
  selected,
  unread,
  onOpen,
  onRename,
  onDelete,
  onClear,
}: {
  bot: BotRow;
  selected: boolean;
  unread: number;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  
  onClear?: () => void;
}) {
  const { t } = useLocale();
  const { name } = bot;
  const pinKey = botPinKey(bot);
  const pinned = useFlowPins().has(pinKey);
  const deleteLabel = t("flowMemberDelete");
  const indexedBusy = useFlowStore(state => state.busyBotIds?.has(bot.agentId) ?? false);
  const busy = indexedBusy || (bot.channel?.runningThreads ?? 0) > 0 || (bot.channel?.workingMembers ?? 0) > 0;
  const menu = useOptionalContextMenu(() => ({
    label: name,
    entries: [
      {
        type: "action",
        id: "pin",
        label: pinned ? t("flowDirectoryUnpin") : t("flowDirectoryPin"),
        run: () => setFlowPinned(pinKey, !pinned),
      },
      {
        type: "action",
        id: "rename",
        label: t("flowDirectoryRename"),
        restoreFocus: false,
        run: onRename,
      },
      ...(onClear
        ? [
            { type: "separator" as const },
            {
              type: "action" as const,
              id: "clear",
              label: t("flowClearHistory"),
              restoreFocus: false,
              run: onClear,
            },
          ]
        : []),
      { type: "separator" },
      {
        type: "action",
        id: "delete",
        label: deleteLabel,
        danger: true,
        restoreFocus: false,
        run: onDelete,
      },
    ],
  }));

  
  
  const { openFromAnchor: _openFromAnchor, ...menuProps } = menu;
  const showUnread = !selected && unread > 0;

  return (
    <button
      type="button"
      className="workspace-sidebar__level-item"
      aria-current={selected ? "true" : undefined}
      aria-description={busy ? t("flowStatusRunning") : undefined}
      title={name}
      onClick={onOpen}
      {...menuProps}
    >
      <FlowAvatar
        member={{ agentId: bot.agentId, name: bot.name, hue: bot.member?.hue ?? hueOf(bot.agentId) }}
        seed={bot.agentId}
        size="sm"
        busy={busy}
        idleTricks={false}
        state="idle"
      />
      <span className="workspace-sidebar__level-name">{name}</span>
      {pinned || showUnread ? (
        <span className="workspace-sidebar__level-trailing">
          {pinned && <Pin size={11} aria-hidden="true" className="workspace-sidebar__level-mark" />}
          {showUnread && <UnreadBadge count={unread} />}
        </span>
      ) : null}
    </button>
  );
}

function UnreadBadge({ count }: { count: number }) {
  const { t } = useLocale();
  const label = count > 99 ? "99+" : String(count);
  return (
    <Badge size="sm" tone="accent" className="workspace-sidebar__level-unread">
      <span aria-hidden="true">{label}</span>
      <span className="sr-only">{t("flowUnreadMessages", { count: label })}</span>
    </Badge>
  );
}


function RenameDialog({
  target,
  onClose,
}: {
  target: { kind: "group" | "bot"; id: string; name: string; channelId?: string };
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [draft, setDraft] = useState(target.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = draft.trim();

  const save = async () => {
    if (!name || pending) return;
    if (name === target.name) {
      onClose();
      return;
    }
    setPending(true);
    setError(null);
    try {
      if (target.kind === "group") {
        const channel = await flowApi.patchChannel(target.id, { name });
        applyChannelName(channel.id, channel.name);
      } else {
        const entry = useFlowStore
          .getState()
          .directory?.find((item) => item.member.agentId === target.id);
        if (entry) {
          await saveFlowMember(entry.member.agentId, { name });
        } else if (target.channelId) {
          
          const channel = await flowApi.patchChannel(target.channelId, { name });
          applyChannelName(channel.id, channel.name);
        } else {
          throw new Error("no direct chat");
        }
      }
      onClose();
    } catch {
      setPending(false);
      setError(t("flowGroupSaveFailed"));
    }
  };

  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t("flowDirectoryRenameTitle", { name: target.name })}</DialogTitle>
            <DialogCloseButton />
          </DialogHeader>
          <DialogBody>
            <Field>
              <Label>{t("flowGroupName")}</Label>
              <Input
                value={draft}
                maxLength={80}
                autoFocus
                aria-label={t("flowGroupName")}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void save();
                }}
              />
            </Field>
            {error ? (
              <p className="flow-d-note bad" role="alert">
                {error}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("flowCancel")}
            </Button>
            <Button
              variant="primary"
              pending={pending}
              disabled={!name}
              onClick={() => void save()}
            >
              {t("flowGroupSave")}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}






function RemoveDialog({
  target,
  onClose,
}: {
  target:
    | { kind: "group"; id: string; name: string; activeThreads: number }
    | { kind: "bot"; id: string; name: string; channelId?: string; groups: number };
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const group = target.kind === "group";

  const confirm = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (target.kind === "group") {
        await flowApi.deleteChannel(target.id, { force: target.activeThreads > 0 });
        useFlowStore.getState().removeChannel(target.id);
      } else {
        await deleteFlowMember(target.id);
        if (target.channelId) useFlowStore.getState().removeChannel(target.channelId);
      }
      onClose();
    } catch {
      setPending(false);
      setError(group ? t("flowGroupDissolveFailed") : t("flowMemberDeleteFailed"));
    }
  };

  const consequence =
    target.kind === "group"
      ? target.activeThreads > 0
        ? t("flowGroupDissolveInFlight", { n: target.activeThreads })
        : t("flowGroupDissolveConsequence")
      : t("flowMemberDeleteConsequence", { name: target.name, n: target.groups });

  const confirmLabel =
    target.kind === "group"
      ? target.activeThreads > 0
        ? t("flowGroupDissolveForceConfirm", { n: target.activeThreads })
        : t("flowGroupDissolveConfirm")
      : t("flowMemberDeleteConfirm");

  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>
              {group ? t("flowGroupDissolve") : t("flowMemberDelete")}
            </DialogTitle>
            <DialogCloseButton />
          </DialogHeader>
          <DialogBody>
            <p className="flow-d-note">{consequence}</p>
            {error ? (
              <p className="flow-d-note bad" role="alert">
                {error}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("flowCancel")}
            </Button>
            <Button
              variant="danger"
              pending={pending}
              onClick={() => void confirm()}
            >
              <Trash2 size={13} aria-hidden="true" />
              {confirmLabel}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}





function hueOf(id: string): number {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}
