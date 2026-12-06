import { useMemo } from "react";
import { create } from "zustand";
import type { SessionEnvironmentInputSource } from "../../../adapters/transport/agentRuntime";

export type WorkspaceTabKind = "file" | "diff" | "subagent" | "input" | "plan";
export type WorkspacePresentation = "dock" | "focus";

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  inputSource?: SessionEnvironmentInputSource;
  title: string;
  
  path?: string;
  
  rootId?: string;
  
  sessionId?: string;
  

  plan?: { sessionId: string; revision: number };
  
  line?: number | null;
  
  dirty?: boolean;
}

export interface SideChatState {
  
  sessionId: string | null;
  
  open: boolean;
}






export interface WorkspaceLayout {
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  presentation: WorkspacePresentation;
  
  selectedRootId?: string;
}

export interface WorkspaceSessionState extends WorkspaceLayout {
  
  subagent?: { sessionId: string; title: string; fullscreen?: boolean };
  
  sideChat?: SideChatState;
}

type SessionWorkspaceRecord = Record<string, WorkspaceSessionState>;
type WorkspaceLayoutRecord = Record<string, WorkspaceLayout>;
type WorkspaceSaveHandler = () => Promise<boolean>;

interface WorkspaceTabResource {
  draft?: string;
  save?: WorkspaceSaveHandler;
  active: boolean;
}
export interface WorkspaceDraftLease {
  readonly state: WorkspaceTabResource;
}
const resources = new Map<string, Map<string, WorkspaceTabResource>>();








function layoutScope(): string {
  return `layout:${useSessionWorkspaceStore.getState().activeWorkspaceId}`;
}

function resource(scope: string, tabId: string): WorkspaceTabResource {
  let tabs = resources.get(scope);
  if (!tabs) {
    tabs = new Map();
    resources.set(scope, tabs);
  }
  let state = tabs.get(tabId);
  if (!state) {
    state = { active: true };
    tabs.set(tabId, state);
  }
  return state;
}
export function acquireWorkspaceDraftLease(
  sessionId: string,
  tabId: string,
): WorkspaceDraftLease {
  return { state: resource(layoutScope(), tabId) };
}
function currentResource(
  sessionId: string,
  tabId: string,
  lease?: WorkspaceDraftLease,
) {
  const scope = layoutScope();
  const current = resources.get(scope)?.get(tabId);
  if (lease && (!lease.state.active || lease.state !== current))
    return undefined;
  return current;
}
function retireWorkspaceTab(sessionId: string, tabId: string) {
  const scope = layoutScope();
  const tabs = resources.get(scope),
    state = tabs?.get(tabId);
  if (state) {
    state.active = false;
    delete state.draft;
    delete state.save;
  }
  tabs?.delete(tabId);
  if (!tabs?.size) resources.delete(scope);
}
function retireWorkspaceSession(_sessionId: string, keepId?: string) {
  const scope = layoutScope();
  const tabs = resources.get(scope);
  if (!tabs) return;
  for (const id of [...tabs.keys()])
    if (id !== keepId) retireWorkspaceTab(_sessionId, id);
}
export function registerWorkspaceSaveHandler(
  sessionId: string,
  tabId: string,
  handler: WorkspaceSaveHandler,
  lease?: WorkspaceDraftLease,
): () => void {
  const state = lease
    ? currentResource(sessionId, tabId, lease)
    : resource(layoutScope(), tabId);
  if (!state) return () => {};
  state.save = handler;
  return () => {
    if (state.save === handler) delete state.save;
  };
}
export async function saveWorkspaceTab(
  sessionId: string,
  tabId: string,
): Promise<boolean> {
  return (await currentResource(sessionId, tabId)?.save?.()) ?? false;
}
export function setWorkspaceDraft(
  sessionId: string,
  tabId: string,
  content: string,
  lease?: WorkspaceDraftLease,
): void {
  const state = lease
    ? currentResource(sessionId, tabId, lease)
    : resource(layoutScope(), tabId);
  if (state) state.draft = content;
}
export function getWorkspaceDraft(
  sessionId: string,
  tabId: string,
  lease?: WorkspaceDraftLease,
): string | undefined {
  return currentResource(sessionId, tabId, lease)?.draft;
}
export function clearWorkspaceDraft(sessionId: string, tabId: string): void {
  const state = currentResource(sessionId, tabId);
  if (state) delete state.draft;
}
export function isWorkspaceDraftLeaseActive(
  sessionId: string,
  tabId: string,
  lease: WorkspaceDraftLease,
): boolean {
  return !!currentResource(sessionId, tabId, lease);
}
export function workspaceResourceCounts() {
  let tabs = 0,
    drafts = 0,
    handlers = 0;
  for (const session of resources.values())
    for (const state of session.values()) {
      tabs++;
      if (state.draft !== undefined) drafts++;
      if (state.save) handlers++;
    }
  return { sessions: resources.size, tabs, drafts, handlers };
}

interface SessionWorkspaceStoreState {
  
  layouts: WorkspaceLayoutRecord;
  
  activeWorkspaceId: string;
  
  sessions: SessionWorkspaceRecord;
  
  setActiveWorkspace: (workspaceId: string) => void;
  openSubagent: (
    sessionId: string,
    childSessionId: string,
    title: string,
  ) => void;
  closeSubagent: (sessionId: string) => void;
  setSubagentFullscreen: (sessionId: string, fullscreen: boolean) => void;
  
  openSideChat: (sessionId: string) => void;
  collapseSideChat: (sessionId: string) => void;
  
  attachSideChat: (sessionId: string, childSessionId: string) => void;
  
  discoverSideChat: (sessionId: string, childSessionId: string) => void;
  
  forgetSideChat: (sessionId: string) => void;
  openTab: (sessionId: string, tab: Omit<WorkspaceTab, "id">) => void;
  activateTab: (sessionId: string, id: string) => void;
  selectRepository: (sessionId: string, rootId: string) => void;
  
  showDashboard: (sessionId: string) => void;
  closeTab: (sessionId: string, id: string) => void;
  closeOthers: (sessionId: string, id: string) => void;
  renameFileTabs: (
    sessionId: string,
    rootId: string | undefined,
    oldPath: string,
    newPath: string,
  ) => void;
  closeFileTabs: (
    sessionId: string,
    rootId: string | undefined,
    path: string,
  ) => void;
  closeAll: (sessionId: string) => void;
  setTabDirty: (sessionId: string, id: string, dirty: boolean) => void;
  setPresentation: (
    sessionId: string,
    presentation: WorkspacePresentation,
  ) => void;
  enterFocus: (sessionId: string) => void;
  exitFocus: (sessionId: string) => void;
  resetSession: (sessionId: string) => void;
  removeSessions: (sessionIds: Iterable<string>) => void;
}

export const DEFAULT_WORKSPACE_ID = "default";

export const EMPTY_WORKSPACE_LAYOUT: WorkspaceLayout = Object.freeze({
  tabs: [],
  activeTabId: null,
  presentation: "dock",
});

export const EMPTY_SESSION_WORKSPACE: WorkspaceSessionState = Object.freeze({
  ...EMPTY_WORKSPACE_LAYOUT,
});

function tabIdentity(tab: Omit<WorkspaceTab, "id">): string {
  if (tab.kind === "input")
    return `input@${encodeURIComponent(tab.rootId ?? "")}:${tab.inputSource?.toolCallId ?? `${tab.inputSource?.kind}:${tab.inputSource?.label}`}`;
  if (tab.kind === "plan")
    return `plan:${encodeURIComponent(tab.plan?.sessionId ?? "")}:${tab.plan?.revision ?? ""}`;
  return tab.kind === "subagent"
    ? `subagent:${tab.sessionId ?? ""}`
    : `${tab.kind}${tab.rootId ? `@${encodeURIComponent(tab.rootId)}` : ""}:${tab.path ?? ""}`;
}

export function workspaceLayoutOf(state: {
  layouts: WorkspaceLayoutRecord;
  activeWorkspaceId: string;
}): WorkspaceLayout {
  return state.layouts[state.activeWorkspaceId] ?? EMPTY_WORKSPACE_LAYOUT;
}

function patchLayout(
  layouts: WorkspaceLayoutRecord,
  workspaceId: string,
  patch: (current: WorkspaceLayout) => WorkspaceLayout,
): WorkspaceLayoutRecord {
  const current = layouts[workspaceId] ?? EMPTY_WORKSPACE_LAYOUT;
  const next = patch(current);
  if (next === current) return layouts;
  return { ...layouts, [workspaceId]: next };
}

function patchSession(
  sessions: SessionWorkspaceRecord,
  sessionId: string,
  patch: (current: WorkspaceSessionState) => WorkspaceSessionState,
): SessionWorkspaceRecord {
  const current = sessions[sessionId] ?? EMPTY_SESSION_WORKSPACE;
  const next = patch(current);
  if (next === current) return sessions;
  return { ...sessions, [sessionId]: next };
}


function layoutPatch(
  state: { layouts: WorkspaceLayoutRecord; activeWorkspaceId: string },
  patch: (current: WorkspaceLayout) => WorkspaceLayout,
): WorkspaceLayoutRecord {
  return patchLayout(state.layouts, state.activeWorkspaceId, patch);
}

export const useSessionWorkspaceStore = create<SessionWorkspaceStoreState>(
  (set, get) => ({
    layouts: {},
    activeWorkspaceId: DEFAULT_WORKSPACE_ID,
    sessions: {},

    setActiveWorkspace: (workspaceId) => {
      const next = workspaceId || DEFAULT_WORKSPACE_ID;
      if (get().activeWorkspaceId === next) return;
      set({ activeWorkspaceId: next });
    },

    openSubagent: (sessionId, childSessionId, title) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) => ({
          ...current,
          subagent: { sessionId: childSessionId, title },
        })),
      })),

    closeSubagent: (sessionId) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) => ({
          ...current,
          subagent: undefined,
        })),
      })),

    setSubagentFullscreen: (sessionId, fullscreen) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) =>
          current.subagent
            ? { ...current, subagent: { ...current.subagent, fullscreen } }
            : current,
        ),
      })),

    openSideChat: (sessionId) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) => ({
          ...current,
          
          subagent: undefined,
          sideChat: { sessionId: current.sideChat?.sessionId ?? null, open: true },
        })),
      })),

    collapseSideChat: (sessionId) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) =>
          current.sideChat?.open
            ? { ...current, sideChat: { ...current.sideChat, open: false } }
            : current,
        ),
      })),

    attachSideChat: (sessionId, childSessionId) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) =>
          current.sideChat?.sessionId === childSessionId && current.sideChat.open
            ? current
            : { ...current, sideChat: { sessionId: childSessionId, open: true } },
        ),
      })),

    discoverSideChat: (sessionId, childSessionId) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) =>
          current.sideChat
            ? current
            : { ...current, sideChat: { sessionId: childSessionId, open: false } },
        ),
      })),

    forgetSideChat: (sessionId) =>
      set((state) => ({
        sessions: patchSession(state.sessions, sessionId, (current) =>
          current.sideChat
            ? { ...current, sideChat: undefined }
            : current,
        ),
      })),

    openTab: (_sessionId, tab) =>
      set((state) => {
        const id = tabIdentity(tab);
        return {
          layouts: layoutPatch(state, (current) => {
            const existing = current.tabs.some((item) => item.id === id);
            return {
              ...current,
              
              tabs: existing
                ? current.tabs.map((item) =>
                    item.id === id && tab.line != null
                      ? { ...item, line: tab.line }
                      : item,
                  )
                : [...current.tabs, { ...tab, id }],
              activeTabId: id,
            };
          }),
        };
      }),

    selectRepository: (_sessionId, selectedRootId) =>
      set((state) => ({
        layouts: layoutPatch(state, (current) => ({
          ...current,
          selectedRootId,
        })),
      })),

    activateTab: (_sessionId, id) =>
      set((state) => ({
        layouts: layoutPatch(state, (current) => ({
          ...current,
          activeTabId: id,
        })),
      })),

    showDashboard: (_sessionId) =>
      set((state) => ({
        layouts: layoutPatch(state, (current) => ({
          ...current,
          activeTabId: null,
        })),
      })),

    closeTab: (sessionId, id) => {
      retireWorkspaceTab(sessionId, id);
      set((state) => ({
        layouts: layoutPatch(state, (current) => {
          const tabs = current.tabs.filter((item) => item.id !== id);
          const activeTabId =
            current.activeTabId === id
              ? (tabs[tabs.length - 1]?.id ?? null)
              : current.activeTabId;
          return {
            ...current,
            tabs,
            activeTabId,
            presentation: tabs.length === 0 ? "dock" : current.presentation,
          };
        }),
      }));
    },

    renameFileTabs: (sessionId, rootId, oldPath, newPath) =>
      set((state) => ({
        layouts: layoutPatch(state, (current) => {
          const tabs = current.tabs.map((tab) => {
            if (
              (tab.kind !== "file" && tab.kind !== "diff") ||
              tab.rootId !== rootId ||
              tab.path !== oldPath
            )
              return tab;
            const title = tab.title.replace(
              oldPath.split(/[\\/]/).pop() ?? oldPath,
              newPath.split(/[\\/]/).pop() ?? newPath,
            );
            const next = { ...tab, path: newPath, title };
            const id = tabIdentity(next);
            const draft = getWorkspaceDraft(sessionId, tab.id);
            retireWorkspaceTab(sessionId, tab.id);
            if (draft !== undefined) setWorkspaceDraft(sessionId, id, draft);
            return { ...next, id };
          });
          const activeIndex = current.tabs.findIndex(
            (tab) => tab.id === current.activeTabId,
          );
          return {
            ...current,
            tabs,
            activeTabId:
              activeIndex < 0 ? current.activeTabId : tabs[activeIndex].id,
          };
        }),
      })),

    closeFileTabs: (sessionId, rootId, path) => {
      const tabs =
        workspaceLayoutOf(get()).tabs.filter(
          (tab) =>
            (tab.kind === "file" || tab.kind === "diff") &&
            tab.rootId === rootId &&
            tab.path === path,
        ) ?? [];
      for (const tab of tabs) get().closeTab(sessionId, tab.id);
    },

    closeOthers: (sessionId, id) => {
      retireWorkspaceSession(sessionId, id);
      set((state) => ({
        layouts: layoutPatch(state, (current) => ({
          ...current,
          tabs: current.tabs.filter((item) => item.id === id),
          activeTabId: id,
        })),
      }));
    },

    closeAll: (sessionId) => {
      retireWorkspaceSession(sessionId);
      set((state) => ({
        layouts: layoutPatch(state, (current) => ({
          ...current,
          tabs: [],
          activeTabId: null,
          presentation: "dock",
        })),
      }));
    },

    setTabDirty: (_sessionId, id, dirty) =>
      set((state) => {
        const current = workspaceLayoutOf(state);
        let changed = false;
        const tabs = current.tabs.map((tab) => {
          if (tab.id !== id || !!tab.dirty === dirty) return tab;
          changed = true;
          return { ...tab, dirty: dirty || undefined };
        });
        return changed
          ? {
              layouts: {
                ...state.layouts,
                [state.activeWorkspaceId]: { ...current, tabs },
              },
            }
          : state;
      }),

    setPresentation: (_sessionId, presentation) =>
      set((state) => ({
        layouts: layoutPatch(state, (current) =>
          current.presentation === presentation
            ? current
            : { ...current, presentation },
        ),
      })),

    enterFocus: (sessionId) => {
      useSessionWorkspaceStore.getState().setPresentation(sessionId, "focus");
    },

    exitFocus: (sessionId) => {
      useSessionWorkspaceStore.getState().setPresentation(sessionId, "dock");
    },

    resetSession: (sessionId) => {
      set((state) => {
        if (!(sessionId in state.sessions)) return state;
        const sessions = { ...state.sessions };
        delete sessions[sessionId];
        return { sessions };
      });
    },

    removeSessions: (sessionIds) =>
      set((state) => {
        const removed = new Set(sessionIds);
        let changed = false;
        const sessions = { ...state.sessions };
        for (const sessionId of removed) {
          if (sessionId in sessions) {
            delete sessions[sessionId];
            changed = true;
          }
        }
        
        for (const [ownerId, workspace] of Object.entries(sessions)) {
          if (!workspace.subagent || !removed.has(workspace.subagent.sessionId))
            continue;
          sessions[ownerId] = { ...workspace, subagent: undefined };
          changed = true;
        }
        
        const layout = workspaceLayoutOf(state);
        const tabs = layout.tabs.filter(
          (tab) => tab.kind !== "subagent" || !removed.has(tab.sessionId ?? ""),
        );
        const layoutChanged = tabs.length !== layout.tabs.length;
        if (layoutChanged) {
          for (const tab of layout.tabs)
            if (!tabs.includes(tab)) retireWorkspaceTab(tab.sessionId ?? "", tab.id);
          changed = true;
        }
        if (!changed) return state;
        return {
          sessions,
          ...(layoutChanged
            ? {
                layouts: {
                  ...state.layouts,
                  [state.activeWorkspaceId]: {
                    ...layout,
                    tabs,
                    activeTabId: tabs.some(
                      (tab) => tab.id === layout.activeTabId,
                    )
                      ? layout.activeTabId
                      : null,
                    presentation: tabs.length === 0 ? "dock" : layout.presentation,
                  },
                },
              }
            : {}),
        };
      }),
  }),
);





export function useSessionWorkspace(
  sessionId: string | null | undefined,
): WorkspaceSessionState {
  const layout = useSessionWorkspaceStore(
    (state) => state.layouts[state.activeWorkspaceId] ?? EMPTY_WORKSPACE_LAYOUT,
  );
  const subagent = useSessionWorkspaceStore((state) =>
    sessionId ? state.sessions[sessionId]?.subagent : undefined,
  );
  const sideChat = useSessionWorkspaceStore((state) =>
    sessionId ? state.sessions[sessionId]?.sideChat : undefined,
  );
  return useMemo(() => {
    if (!sessionId) return EMPTY_SESSION_WORKSPACE;
    if (!subagent && !sideChat) return layout;
    return {
      ...layout,
      ...(subagent ? { subagent } : {}),
      ...(sideChat ? { sideChat } : {}),
      
      ...(subagent ? { presentation: "dock" as const } : {}),
    };
  }, [layout, sessionId, sideChat, subagent]);
}


export function useWorkspaceLayout(): WorkspaceLayout {
  return useSessionWorkspaceStore(
    (state) => state.layouts[state.activeWorkspaceId] ?? EMPTY_WORKSPACE_LAYOUT,
  );
}


export function openWorkspaceTab(
  sessionId: string,
  tab: Omit<WorkspaceTab, "id">,
): void {
  const store = useSessionWorkspaceStore.getState();
  store.openTab(sessionId, tab);
}

export function showWorkspaceDashboard(sessionId: string): void {
  const store = useSessionWorkspaceStore.getState();
  store.showDashboard(sessionId);
}

export function activateWorkspaceTab(sessionId: string, tabId: string): void {
  const store = useSessionWorkspaceStore.getState();
  store.activateTab(sessionId, tabId);
}

export function openWorkspaceFile(
  sessionId: string,
  path: string,
  line: number | null = null,
  rootId?: string,
  _rootName?: string,
): void {
  const name = path.split(/[\\/]/).pop() || path;
  openWorkspaceTab(sessionId, {
    kind: "file",
    title: name,
    path,
    line,
    ...(rootId ? { rootId } : {}),
  });
}

export function openWorkspaceInputSource(
  sessionId: string,
  source: SessionEnvironmentInputSource,
  rootId?: string,
  _rootName?: string,
): void {
  if (source.path) {
    openWorkspaceFile(sessionId, source.path, null, rootId, _rootName);
    return;
  }
  openWorkspaceTab(sessionId, {
    kind: "input",
    title: source.label,
    inputSource: source,
    rootId,
  });
}

export function openWorkspacePlan(
  sessionId: string,
  revision: number,
  title: string,
): void {
  openWorkspaceTab(sessionId, {
    kind: "plan",
    title,
    plan: { sessionId, revision },
  });
}

export function openWorkspaceDiff(
  sessionId: string,
  path: string,
  rootId?: string,
  _rootName?: string,
): void {
  const name = path.split(/[\\/]/).pop() || path;
  openWorkspaceTab(sessionId, {
    kind: "diff",
    title: name,
    path,
    ...(rootId ? { rootId } : {}),
  });
}

export function openWorkspaceSubagent(
  ownerSessionId: string,
  subagentSessionId: string,
  title: string,
): void {
  useSessionWorkspaceStore
    .getState()
    .openSubagent(ownerSessionId, subagentSessionId, title);
}
