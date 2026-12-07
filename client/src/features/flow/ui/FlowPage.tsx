import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Eraser } from "lucide-react";
import { isCollaborationFlowChannelKind } from "../../../../../packages/contracts/flow";
import type { FlowMessageOptions, FlowPatchChannelRequest } from "../../../../../packages/contracts/flow";
import { useNavigate, useSearchParams } from "react-router-dom";
import { flowApi } from "../../../adapters/transport/flow";
import { useLocale } from "../../../shared/hooks/useLocale";
import { listen } from "../../../shared/core/dom";
import { Button } from "../../../shared/ui/ui/Button";
import { Popover, PopoverButton, PopoverPanel } from "../../../shared/ui/ui/Popover";
import { useShellStore } from "../../../shared/state/shellStore";
import { sessionPath } from "../../agent-workspace/sessionRoutes";
import { useFlowOpenTarget } from "../attach/use-flow-open-target";
import { useFlowListSync } from "../data/flow-list-sync";
import { getFlowOutbox } from "../data/flow-outbox";
import { applyCard, applyThread } from "../data/flow-reducers";
import { isHiddenFlowChannel, useFlowStore, type FlowDrawerTab } from "../data/flow-store";
import { createFlowChannelSync, createFlowSync, type FlowChannelSync } from "../data/flow-sync";
import { flowThreadCounts } from "../data/flow-thread-state";
import {
  flowSummaryFromChannel,
  type FlowCard,
  type FlowCardActionKind,
  type FlowCardAnswers,
  type FlowMessageAttachment,
  type FlowThread,
  type FlowThreadControl,
} from "../data/flow-types";
import { PeerConversation } from "./PeerConversation";
import { ChatStream, type ChatStreamHandle } from "./ChatStream";
import { ClearHistoryDialog } from "./ClearHistoryDialog";
import { Composer } from "./Composer";
import { qAvatarFill } from "./q-avatar/qAvatarMath";
import { FlowActionsContext, type FlowActions } from "./flow-actions";
import { IconSliders, StatusPill } from "./flow-bits";
import { ThreadDrawer } from "./ThreadDrawer";
import "./flow.css";

const EMPTY_THREADS: Record<string, FlowThread> = {};
const READ_DELAY_MS = 600;

const noSnapshot = () => null;
const noop = () => {};


function handleFlowEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (document.querySelector("[role='dialog']")) return;
  const state = useFlowStore.getState();
  if (state.replyTo) state.setReplyTo(null);
  else if (state.drawer.open) state.setDrawer({ open: false });
}

const actionId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `act-${crypto.randomUUID()}`
    : `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;






export default function FlowPage() {
  return <FlowWorkspace />;
}

function FlowWorkspace() {
  const navigate = useNavigate();
  const listState = useFlowStore((s) => s.listState);
  const hasChannels = useFlowStore((s) => Object.keys(s.summaries).length > 0);
  const activeId = useFlowStore((s) => s.activeChannelId);
  const drawerOpen = useFlowStore((s) => s.drawer.open);

  
  useFlowListSync(true);
  const [searchParams] = useSearchParams();
  const channelFromUrl = searchParams.get("channel");

  
  useFlowOpenTarget();

  
  const syncChannelFromUrl = useCallback(() => {
    if (!channelFromUrl) return noop;
    if (!isHiddenFlowChannel(channelFromUrl)) useFlowStore.getState().setActiveChannel(channelFromUrl);
    return noop;
  }, [channelFromUrl]);
  useSyncExternalStore(syncChannelFromUrl, noSnapshot, noSnapshot);

  const refuseHiddenActive = useCallback(() => {
    const id = useFlowStore.getState().activeChannelId;
    if (!id) return noop;
    if (isHiddenFlowChannel(id)) useFlowStore.getState().setActiveChannel(null);
    return noop;
  }, [listState, activeId]);
  useSyncExternalStore(refuseHiddenActive, noSnapshot, noSnapshot);

  
  const pickDefaultChannel = useCallback(() => {
    if (listState !== "ready" || activeId || channelFromUrl) return noop;
    const all = Object.values(useFlowStore.getState().summaries).filter((c) => c.kind === "direct");
    const first = all.sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""))[0];
    if (first) useFlowStore.getState().setActiveChannel(first.channelId);
    return noop;
  }, [listState, activeId, channelFromUrl]);
  useSyncExternalStore(pickDefaultChannel, noSnapshot, noSnapshot);

  const openSession = useCallback(
    (sessionId: string, targetProjectId: string) => navigate(sessionPath(targetProjectId, sessionId)),
    [navigate],
  );

  
  
  const attachShell = useCallback(
    (node: HTMLDivElement | null) => (node ? listen(document, "keydown", handleFlowEscape) : undefined),
    [],
  );

  const showCreate = listState === "ready" && !hasChannels;

  return (
    <div className="flow-shell" ref={attachShell}>
      <div className="flow-root" data-embedded="workbench" data-drawer={drawerOpen && activeId && !showCreate ? "open" : "closed"}>
        {showCreate || !activeId ? (
          <main className="flow-chat">
          {showCreate ? (
            <div className="flow-create-wrap" />
          ) : listState === "error" && !hasChannels ? (
            <LoadFailed onRetry={() => {
              const sync = createFlowSync();
              void sync.start().finally(() => sync.stop());
            }} />
          ) : null}
          </main>
        ) : (
          <ChannelView
            key={activeId}
            channelId={activeId}
            openSession={openSession}
          />
        )}
      </div>
    </div>
  );
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useLocale();
  return (
    <div className="flow-loadstate" role="alert">
      <p>{t("flowLoadFailed")}</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>{t("flowReload")}</Button>
    </div>
  );
}


function ChannelView({
  channelId,
  openSession,
}: {
  channelId: string;
  openSession: (sessionId: string, projectId: string) => void;
}) {
  const { t } = useLocale();
  const [params, setParams] = useSearchParams();
  const peerId = params.get("channel") === channelId ? params.get("peer") : null;
  const ownerId = useFlowStore(s => s.channels[channelId]?.members[0]?.agentId);
  const openPeer = useCallback((id: string) => setParams(current => {
    const next = new URLSearchParams(current);
    next.set("channel", channelId);
    next.set("peer", id);
    return next;
  }), [channelId, setParams]);
  const backFromPeer = () => setParams(current => {
    const next = new URLSearchParams(current);
    next.delete("peer");
    return next;
  }, { replace: true });
  const load = useFlowStore((s) => s.channelLoad[channelId] ?? "idle");
  const ready = useFlowStore((s) => Boolean(s.channels[channelId]?.channel));
  const drawerOpen = useFlowStore((s) => s.drawer.open);
  
  const avatarFill = useFlowStore((s) => qAvatarFill(s.channels[channelId]?.members?.[0]?.hue));
  const stream = useRef<ChatStreamHandle>(null);
  const sync = useRef<FlowChannelSync | null>(null);

  
  
  const connectChannelSync = useCallback(() => {
    const instance = createFlowChannelSync(channelId);
    sync.current = instance;
    void instance.start();
    return () => {
      instance.stop();
      if (sync.current === instance) sync.current = null;
    };
  }, [channelId]);
  useSyncExternalStore(connectChannelSync, noSnapshot, noSnapshot);

  
  
  
  const readTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const readSent = useRef(0);
  const onSeen = useCallback(
    (seq: number) => {
      if (seq <= readSent.current) return;
      clearTimeout(readTimer.current);
      readTimer.current = setTimeout(() => {
        readSent.current = seq;
        flowApi.markRead(channelId, seq).then(
          ({ readSeq }) => useFlowStore.getState().applyReadPosition(channelId, readSeq),
          () => {
            readSent.current = 0;
          },
        );
      }, READ_DELAY_MS);
    },
    [channelId],
  );
  
  const attachChat = useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    return () => clearTimeout(readTimer.current);
  }, []);

  const actions = useMemo<FlowActions>(() => {
    const store = useFlowStore.getState;
    const openThread = (threadId: string, resultRunId?: string) => store().setDrawer({ open: true, threadId, resultRunId: resultRunId ?? null });
    return {
      channelId,
      cardAction: async (card: FlowCard, action: FlowCardActionKind, option?: number, answers?: FlowCardAnswers) => {
        const response = await flowApi.cardAction(channelId, card.cardId, {
          action,
          ...(action === "pick" ? { option: option ?? 0 } : {}),
          ...(action === "answer" ? { answers: answers ?? {} } : {}),
          expectedRevision: card.revision,
          actionId: actionId(),
        });
        store().updateChannel(channelId, (s) => applyCard(s, response.card));
      },
      control: async (threadId: string, control: FlowThreadControl) => {
        const previous = store().channels[channelId]?.threads[threadId];
        const stopped = control === "stop" && previous
          ? { ...previous, status: "stopped" as const }
          : undefined;
        if (stopped) store().updateChannel(channelId, (s) => ({
          ...s, threads: { ...s.threads, [threadId]: stopped },
        }));
        try {
          const detail = await flowApi.controlThread(threadId, { control, actionId: actionId() });
          store().updateChannel(channelId, (s) => applyThread(s, detail.thread));
        } catch (error) {
          if (stopped && previous) store().updateChannel(channelId, (s) =>
            s.threads[threadId] === stopped
              ? { ...s, threads: { ...s.threads, [threadId]: previous } }
              : s,
          );
          throw error;
        }
      },
      openThread,
      openPeer,
      replyTo: (threadId: string) => {
        store().setReplyTo(threadId);
        
        if (typeof matchMedia === "function" && matchMedia("(max-width: 1080px)").matches) store().setDrawer({ open: false });
      },
    };
  }, [channelId, openPeer]);

  const outbox = getFlowOutbox();
  const send = useCallback(
    (
      text: string,
      replyToThreadId?: string,
      options?: FlowMessageOptions,
      attachments?: FlowMessageAttachment[],
      targetProjectId?: string,
    ) => {
      outbox.send({
        channelId,
        ...(targetProjectId ? { projectId: targetProjectId } : {}),
        text,
        replyToThreadId,
        ...(attachments?.length ? { attachments } : {}),
        ...(options ? { options } : {}),
      });
      stream.current?.toBottom();
    },
    [outbox, channelId],
  );
  const loadOlder = useCallback(() => sync.current?.loadOlder() ?? Promise.resolve(false), []);
  const reloadTail = useCallback(() => void sync.current?.reload(), []);
  const loadThread = useCallback((threadId: string, resultRunId?: string) => flowApi.thread(threadId, resultRunId), []);
  
  const dissolveChannel = useCallback(async (options?: { force?: boolean }) => {
    await flowApi.deleteChannel(channelId, options);
    useFlowStore.getState().removeChannel(channelId);
  }, [channelId]);

  const patchChannel = useCallback(
    async (patch: FlowPatchChannelRequest) => {
      const channel = await flowApi.patchChannel(channelId, patch);
      useFlowStore.getState().updateChannel(channelId, (s) => ({ ...s, channel: { ...channel, headSeq: s.channel?.headSeq ?? channel.headSeq } }));
      useFlowStore.getState().upsertSummary({ ...(useFlowStore.getState().summaries[channelId] ?? flowSummaryFromChannel(channel)), name: channel.name });
    },
    [channelId],
  );

  return (
    <FlowActionsContext.Provider value={actions}>
      <main className="flow-chat" ref={attachChat} style={{ ["--flow-av-fill" as string]: avatarFill }}>
      {peerId && ownerId && <PeerConversation key={peerId} channelId={channelId} ownerId={ownerId} peerId={peerId} back={backFromPeer} />}
      <div className="flow-direct-pane" inert={Boolean(peerId && ownerId)}>
        <ChannelHeader channelId={channelId} openSession={openSession} />
        {load === "error" && !ready ? (
          <LoadFailed onRetry={reloadTail} />
        ) : (
          <div className="flow-stream-host" data-ready={ready ? "" : undefined}>
            {ready && (
              <ChatStream
                ref={stream}
                channelId={channelId}
                loadOlder={loadOlder}
                onRetry={(id) => outbox.retry(id)}
                onDiscard={(id) => outbox.discard(id)}
                onSeen={peerId ? undefined : onSeen}
                onTailTrimmed={reloadTail}
              />
            )}
          </div>
        )}
        <footer className="flow-foot">
          <ComposerFor channelId={channelId} onSend={send} />
        </footer>
      </div>
      </main>
      <aside className="flow-drawer" aria-label={t("flowBotDetailsAndItems")}>
        {drawerOpen && (
          <ThreadDrawer
            channelId={channelId}
            loadThread={loadThread}
            control={actions.control}
            patchChannel={patchChannel}
            dissolveChannel={dissolveChannel}
            openSession={openSession}
            replyTo={actions.replyTo}
            close={() => useFlowStore.getState().setDrawer({ open: false })}
            onThread={(threadId) => useFlowStore.getState().setDrawer({ open: true, threadId, tab: "threads" })}
          />
        )}
      </aside>
    </FlowActionsContext.Provider>
  );
}

function ComposerFor({
  channelId,
  onSend,
}: {
  channelId: string;
  onSend: (
    text: string,
    replyTo?: string,
    options?: FlowMessageOptions,
    attachments?: FlowMessageAttachment[],
    projectId?: string,
  ) => void;
}) {
  const { t } = useLocale();
  const kind = useFlowStore((s) => s.channels[channelId]?.channel?.kind ?? s.summaries[channelId]?.kind);
  const name = useFlowStore((s) => s.channels[channelId]?.channel?.name ?? s.summaries[channelId]?.name ?? "");
  const channelProjectId = useFlowStore(
    (s) => s.channels[channelId]?.channel?.projectId ?? s.summaries[channelId]?.projectId ?? "",
  );
  
  
  const shellProjectId = useShellStore((s) => s.currentProjectId ?? s.projects[0]?.id ?? "");
  const defaultProjectId = channelProjectId || shellProjectId;
  const placeholder = kind === "direct" ? t("flowPlaceholderDirect", { name }) : t("flowPlaceholderGroup");
  return (
    <Composer
      channelId={channelId}
      defaultProjectId={defaultProjectId}
      placeholder={placeholder}
      onSend={onSend}
    />
  );
}





function RunningPill({
  threads,
  openSession,
}: {
  threads: FlowThread[];
  openSession: (sessionId: string, projectId: string) => void;
}) {
  const { t } = useLocale();
  const label = t("flowRunningCount", { n: threads.length });
  const go = (thread: FlowThread) => openSession(thread.rootSessionId, thread.projectId);
  if (threads.length === 1) {
    return (
      <Button variant="ghost" size="xs" className="flow-pill-btn" aria-label={label} onClick={() => go(threads[0])}>
        <StatusPill status="running">{label}</StatusPill>
      </Button>
    );
  }
  return (
    <Popover>
      {({ close }) => (
        <>
          <PopoverButton className="flow-pill-btn" aria-label={label}>
            <StatusPill status="running">{label}</StatusPill>
          </PopoverButton>
          <PopoverPanel className="min-w-56 max-w-80 !p-1.5">
            <ul role="list" className="m-0 flex list-none flex-col gap-0.5 p-0">
              {threads.map((thread) => (
                <li key={thread.id}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-muted"
                    onClick={() => {
                      close();
                      go(thread);
                    }}
                  >
                    <span className="min-w-0 truncate">{thread.title}</span>
                    <StatusPill status={thread.status}>{t("flowStatusRunning")}</StatusPill>
                  </button>
                </li>
              ))}
            </ul>
          </PopoverPanel>
        </>
      )}
    </Popover>
  );
}

function ChannelHeader({
  channelId,
  openSession,
}: {
  channelId: string;
  openSession: (sessionId: string, projectId: string) => void;
}) {
  const { t } = useLocale();
  const kind = useFlowStore((s) => s.channels[channelId]?.channel?.kind ?? s.summaries[channelId]?.kind);
  const name = useFlowStore((s) => s.channels[channelId]?.channel?.name ?? s.summaries[channelId]?.name ?? "");
  const [clearing, setClearing] = useState(false);
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const drawer = useFlowStore((s) => s.drawer);
  const { runningThreads, waiting } = useMemo(() => {
    const list = Object.values(threads);
    const runningList: FlowThread[] = [];
    for (const thread of list) {
      if (thread.status === "running") runningList.push(thread);
    }
    
    return { runningThreads: runningList, waiting: flowThreadCounts(list).needsYou };
  }, [threads]);
  const running = runningThreads.length;
  const open = (tab: FlowDrawerTab) =>
    useFlowStore.getState().setDrawer(
      drawer.open && !drawer.threadId && drawer.tab === tab ? { open: false } : { open: true, threadId: null, tab },
    );

  const panelLabel = t(kind === "direct" ? "flowBotDetailsAndItems" : "flowMembersAndThreads");
  const panelButton = (
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      className="flow-panel-btn"
      aria-label={panelLabel}
      aria-expanded={drawer.open}
      title={panelLabel}
      onClick={() => open("members")}
    >
      <IconSliders size={16} aria-hidden="true" />
    </Button>
  );

  
  
  
  
  
  const hasChrome = running > 0 || waiting > 0 || (kind !== undefined && isCollaborationFlowChannelKind(kind));
  
  const clearButton =
    kind === "direct" ? (
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        className="flow-panel-btn"
        aria-label={t("flowClearHistory")}
        title={t("flowClearHistory")}
        onClick={() => setClearing(true)}
      >
        <Eraser size={16} aria-hidden="true" />
      </Button>
    ) : null;
  const clearDialog = clearing ? (
    <ClearHistoryDialog channelId={channelId} name={name} onClose={() => setClearing(false)} />
  ) : null;
  if (!hasChrome) {
    return (
      <>
        <div className="flow-panel-toggle">
          {clearButton}
          {panelButton}
        </div>
        {clearDialog}
      </>
    );
  }

  return (
    <>
      <header className="flow-top">
        <div className="flow-meta">
          {running > 0 && <RunningPill threads={runningThreads} openSession={openSession} />}
          {waiting > 0 && (
            <Button variant="ghost" size="xs" className="flow-pill-btn" aria-label={t("flowWaitingCount", { n: waiting })} onClick={() => open("threads")}>
              <StatusPill status="waiting">{t("flowWaitingCount", { n: waiting })}</StatusPill>
            </Button>
          )}
          {clearButton}
          {panelButton}
        </div>
      </header>
      {clearDialog}
    </>
  );
}
