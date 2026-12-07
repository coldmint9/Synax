import "./composerModes.css";
import { composerErrorText } from "./composerErrorPresentation";
import ComposerGitActions from "./git-actions/ComposerGitActions";
import { AlertCircle, MessageCircle, X, Zap } from "@/shared/ui/icons";
import { Goal } from "lucide-react";
import { NewSessionScene } from "./NewSessionScene";
import { welcomePlaceholderDelay } from "./welcomeTyping";
import { NewSessionWelcome } from "./NewSessionWelcome";
import { HomeFeaturePanel } from "../home/HomeFeaturePanel";
import { QuickActionAttachmentBar } from "../quick-actions/QuickActionAttachmentBar";
import {
  QUICK_ACTIONS,
  buildQuickActionLaunch,
  findQuickAction,
  quickActionAttachment,
  quickActionPromptPart,
  restrictQuickActionSkills,
  type QuickAction,
  type QuickActionAttachment,
  type QuickActionLaunch,
} from "../quick-actions/quickActions";
import {
  composerDraftScope,
  sessionComposerText,
  sessionComposerQuickAction,
  sessionComposerReferences,
  sessionComposerSkills,
  sessionComposerSubmitting,
  sessionComposerEditing,
  sessionComposerChangingMode,
  sessionComposerError,
  sessionComposerPermissionTier,
} from "./state/sessionComposerDraftStore";
import { useSessionComposerSelection } from "./useSessionComposerSelection";
import {
  mediaDraftItems,
  prepareQueuedMedia,
  restoreDraftMedia,
  useMediaDraft,
} from "../media/useMediaDraft";
import { useShellStore } from "../../shared/state/shellStore";
import { useQueuedInputDraftStore } from "./state/queuedInputDraftStore";
import {
  clearDraftComposer,
  loadDraftComposer,
  loadDraftComposerContext,
  flushDraftComposerSaves,
  saveDraftComposer,
  saveDraftComposerContext,
  scheduleDraftComposerSave,
} from "./state/draftComposerStore";
import { useComposerCommands } from "./useComposerCommands";
import type {
  GitWorkspaceSelection,
  TurnReference,
} from "../../adapters/transport/agentRuntime";
import { GitWorkspacePicker } from "./GitWorkspacePicker";
import { NewSessionWorkspacePicker } from "./NewSessionWorkspacePicker";
import { readSessionBackendId } from "./synaxSessionTypes";
import { readSessionContextUsage } from "./contextUsage";
import {
  readLastPermissionTier,
  rememberPermissionTier,
} from "./state/permissionTierPreference";
import {
  readLastComposerMode,
  rememberLastComposerMode,
} from "./state/composerModePreference";
import {
  useCallback,
  useRef,
  useMemo,
  useState,
  type RefObject,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  EMPTY_INPUT_QUEUE,
  useAgentSessionStore,
} from "./state/agentSessionStore";
import { GoalBar } from "./GoalBar";
import { GOAL_MODE_MARK, GOAL_PLACEHOLDER, readGoalState } from "./goalBarModel";
import { useConfig } from "../settings/useConfig";
import { useNotificationStore } from "../../shared/state/notificationStore";
import { useLocale } from "../../shared/hooks/useLocale";
import { AgentComposer } from "./composer/AgentComposer";
import { formatModelReference } from "./composer/modelSelection";
import { sessionPath } from "./sessionRoutes";
import {
  isSessionComposerLocked,
  isSessionCompactionRunning,
  sessionHasPendingPermissions,
  canEnqueueSessionInput,
  canSwitchSessionMode,
  isSessionModeSwitchDeferred,
  isSessionResumable,
} from "./sessionComposerState";
import { InputQueueStrip } from "./InputQueueStrip";
import { StartingSessionTranscript, type StartingMessage } from "./StartingSessionTranscript";
import type { RuntimeContentPart } from "../../adapters/transport/runtimeMedia";
import type {
  AgentSession,
  AgentSessionMode,
  ReasoningEffort,
  QueuedInput,
} from "../../adapters/transport/agentRuntime";
import { AgentInteractionPanel } from "./AgentInteractionPanel";
import type { ConversationController } from "./state/conversationController";
import { useScopedConversationValue } from "./state/useConversationState";
import { conversationActions } from "./state/conversationActions";
import { AgentQuickApproval, listPendingPermissions } from "./dock/AgentQuickApproval";
import { effectiveReasoningEfforts } from "../settings/lib/providerPresets";
import {
  readSynaxPermissionTier,
  readSynaxSessionMode,
  readPendingSessionMode,
  isUnsupportedSessionBackend,
  type SynaxPermissionTier,
} from "./synaxSessionTypes";


const FOCUS_HANDOFF_MS = 1000;







function focusComposerEditorSoon(
  inputRef: RefObject<HTMLTextAreaElement | null>,
): () => void {
  const deadline = performance.now() + FOCUS_HANDOFF_MS;
  let frame = requestAnimationFrame(function attempt() {
    if (!document.hasFocus()) return;
    const active = document.activeElement;
    const nothingFocused =
      !active || active === document.body || active === document.documentElement ||
      !(active instanceof Node && active.isConnected);
    if (!nothingFocused) return;
    const input = inputRef.current;
    if (input?.isConnected && !input.disabled &&
        !input.closest('[hidden], [inert], [aria-hidden="true"]')) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
      return;
    }
    if (performance.now() < deadline) frame = requestAnimationFrame(attempt);
  });
  return () => cancelAnimationFrame(frame);
}

interface Props {
  projectId: string;
  session?: AgentSession;
  layout?: "footer" | "centered" | "focusRail";
  onOpenSideChat?: () => void;
  
  statusSlot?: React.ReactNode;
  readingHistory?: boolean;
  scopedConversation?: ConversationController;
}

const availableQuickActions = QUICK_ACTIONS.filter((action) => action.kind === "launch");

export function SessionComposer({
  session,
  projectId,
  layout = "footer",
  onOpenSideChat,
  statusSlot,
  readingHistory = false,
  scopedConversation,
}: Props) {
  const { t, locale } = useLocale();
  const zh = locale === "zh";
  const navigate = useNavigate();
  const sessionId = session?.id;
  const busySendStrategy = useShellStore(state => state.preferences.busySendStrategy);
  const viewKey = composerDraftScope(
    projectId,
    sessionId ?? `draft:${projectId}`,
  );
  const [content, setContent, readContent] = sessionComposerText.useDraft(
    viewKey,
    () => (session ? "" : loadDraftComposer(projectId)),
  );
  const location = useLocation();
  const [workspaceParams] = useSearchParams();
  const preselectedWorktree = location.pathname.endsWith("/sessions/new") ? workspaceParams.get("worktree") : null;
  const preselectedRootId = location.pathname.endsWith("/sessions/new") ? workspaceParams.get("rootId") ?? undefined : undefined;
  
  
  
  const viewResetKey = `${viewKey}\u0000${preselectedWorktree ?? ""}\u0000${preselectedRootId ?? ""}`;
  const initialGitWorkspace = (): GitWorkspaceSelection | undefined =>
    preselectedWorktree && !session
      ? { kind: "worktree", path: preselectedWorktree, rootId: preselectedRootId }
      : undefined;
  const [gitWorkspaceState, setGitWorkspaceState] = useState<{
    key: string;
    value?: GitWorkspaceSelection;
  }>(() => ({
    key: viewResetKey,
    value: initialGitWorkspace(),
  }));
  const gitWorkspace =
    gitWorkspaceState.key === viewResetKey
      ? gitWorkspaceState.value
      : initialGitWorkspace();
  const chooseGitWorkspace = useCallback(
    (value: GitWorkspaceSelection) => setGitWorkspaceState({ key: viewResetKey, value }),
    [viewResetKey],
  );
  const [skillIds, setSkillIds, readSkillIds] = sessionComposerSkills.useDraft(
    viewKey,
    () => [],
  );
  const [submitting, setSubmitting, readSubmitting] =
    sessionComposerSubmitting.useDraft(viewKey, () => false);
  const submitLock = useRef<object | null>(null);
  const submitVersion = useRef(0);
  const viewScope = useRef({ key: viewResetKey });
  const [starting, setStarting] = useState<{ scope: { key: string }; message: StartingMessage } | null>(null);
  const startingMessage = !session && starting?.scope === viewScope.current && starting.scope.key === viewResetKey
    ? starting.message : null;
  const focusedRouteSessionRef = useRef<string | null>(null);
  const [changingMode, setChangingMode] = sessionComposerChangingMode.useDraft(
    viewKey,
    () => false,
  );
  const [editingQueue, setEditingQueue] = sessionComposerEditing.useDraft(
    viewKey,
    () => false,
  );
  const editLock = useRef<object | null>(null);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [launchingActionId, setLaunchingActionId] = useState<string | null>(null);
  const [error, setError] = sessionComposerError.useDraft(viewKey, () => null);
  
  
  
  const [draftMode, setDraftMode] = useState<AgentSessionMode>(readLastComposerMode);
  const updateSessionMode = useAgentSessionStore((s) => s.updateSessionMode);
  const interactionState = useAgentSessionStore((s) => scopedConversation ? null : s.interactionState);
  const scopedActions = useMemo(() => scopedConversation ? conversationActions(scopedConversation) : null, [scopedConversation]);
  const scopedPermissions = useScopedConversationValue(scopedConversation, s => s.history.permissions);
  const scopedInteractions = useScopedConversationValue(scopedConversation, s => s.interactions);
  const scopedInteractionLoading = useScopedConversationValue(scopedConversation, s => s.interactionLoading);
  const scopedInteractionError = useScopedConversationValue(scopedConversation, s => s.interactionError);
  const sendSessionMessage = useAgentSessionStore((s) => s.sendSessionMessage);
  const defaultSubmitOrEnqueue = useAgentSessionStore(
    (s) => s.submitOrEnqueueSessionInput,
  );
  const loadInputQueue = useAgentSessionStore((s) => s.loadInputQueue);
  const removeQueuedInput = useAgentSessionStore((s) => s.removeQueuedInput);
  const forceQueuedInput = useAgentSessionStore((s) => s.forceQueuedInput);
  const moveQueuedInput = useAgentSessionStore((s) => s.moveQueuedInput);
  const mounted = useRef(true);

  const queuedInputs = useAgentSessionStore((s) =>
    sessionId
      ? (s.inputQueues[sessionId] ?? EMPTY_INPUT_QUEUE)
      : EMPTY_INPUT_QUEUE,
  );
  const pendingQueueItems = useAgentSessionStore(s => sessionId ? s.pendingQueueItems?.[sessionId] : undefined);
  const submitSessionDraft = useAgentSessionStore((s) => s.submitSessionDraft);
  const defaultCancel = useAgentSessionStore((s) => s.cancelSessionRun);
  const defaultResume = useAgentSessionStore((s) => s.resumeSession);
  const submitOrEnqueueSessionInput = scopedActions?.submitOrEnqueueSessionInput ?? defaultSubmitOrEnqueue;
  const cancelSessionRun = scopedActions?.cancelSessionRun ?? defaultCancel;
  const resumeSession = scopedActions?.resumeSession ?? defaultResume;
  const refreshSessions = useAgentSessionStore((s) => s.refreshSessions);
  const globalPendingPermissions = useAgentSessionStore((s) =>
    !scopedConversation && sessionHasPendingPermissions(sessionId, s.selectedSessionId, s.permissions),
  );
  const hasPendingPermissions = scopedConversation
    ? listPendingPermissions(scopedPermissions ?? []).length > 0 : globalPendingPermissions;
  const media = useMediaDraft(
    projectId,
    undefined,
    sessionId ? viewKey : undefined,
  );
  const hasMediaInput = media.parts.length > 0;
  const isDraft = !session;
  
  const [references, setReferences, readReferences] =
    sessionComposerReferences.useDraft(
      viewKey,
      () => (isDraft ? loadDraftComposerContext(projectId).references : []),
    );
  
  const [draftAction, setDraftAction] = useState<QuickActionAttachment | null>(null);
  const [sessionAction, setSessionAction] = sessionComposerQuickAction.useDraft(viewKey, () => null);
  const pendingQuickAction = isDraft ? draftAction : sessionAction;
  const setPendingQuickAction = isDraft ? setDraftAction : setSessionAction;
  
  
  
  const createdDraftRef = useRef<{ key: string; session: AgentSession | null }>({
    key: viewResetKey,
    session: null,
  });
  const readCreatedDraft = useCallback(
    () =>
      createdDraftRef.current.key === viewResetKey
        ? createdDraftRef.current.session
        : null,
    [viewResetKey],
  );
  const rememberCreatedDraft = useCallback(
    (created: AgentSession | null) => {
      createdDraftRef.current = { key: viewResetKey, session: created };
    },
    [viewResetKey],
  );
  const createdDraft = readCreatedDraft();
  const [draftMediaHydrated, setDraftMediaHydrated] = useState(!isDraft);
  
  const contextPartsKey = useMemo(
    () => JSON.stringify(media.parts),
    [media.parts],
  );
  const currentInteractions = scopedConversation ? {
    sessionId, items: scopedInteractions ?? [], loading: scopedInteractionLoading, error: scopedInteractionError,
  } : interactionState?.sessionId === sessionId ? interactionState : null;
  const pendingInteractions =
    currentInteractions?.items.filter((item) => item.status === "pending") ??
    [];
  const hasPendingInteractions = pendingInteractions.length > 0;
  const compacting = isSessionCompactionRunning(session);
  
  const isGenerating =
    !compacting &&
    isSessionComposerLocked(session, {
      submitting,
      hasPendingPermissions,
      hasPendingInteractions,
    });
  const queueWhileGenerating =
    !hasPendingInteractions && canEnqueueSessionInput(session);
  const resyncedStaleWaitingRef = useRef(false);

  const { providers, globalConfig, effectiveConfig } = useConfig(projectId);
  
  const backendId = session ? readSessionBackendId(session) : "native";

  const {
    providerId,
    modelId,
    capability,
    reasoningEffort,
    unavailable: unavailableModel,
    setSelection,
    markSubmitted,
  } = useSessionComposerSelection(
    projectId,
    session,
    backendId,
    globalConfig,
    providers,
    effectiveConfig,
  );
  const setReasoningEffort = useCallback(
    (reasoningEffort: ReasoningEffort) => setSelection({ reasoningEffort }),
    [setSelection],
  );
  const [draftPermissionTier, setDraftPermissionTier] =
    sessionComposerPermissionTier.useDraft(viewKey, readLastPermissionTier);
  const permissionTier = session
    ? readSynaxPermissionTier(session.sessionMetadata)
    : draftPermissionTier;
  const [draftSubagentsEnabled, setDraftSubagentsEnabled] = useState(() => {
    try {
      return localStorage.getItem("synax-subagents-enabled") !== "false";
    } catch {
      return true;
    }
  });
  const subagentsEnabled = session
    ? (session.sessionMetadata?.permissionOverrides as
        | { task?: "allow" | "ask" | "deny" }
        | undefined)?.task !== "deny"
    : draftSubagentsEnabled;
  const updateSessionPermissions = useAgentSessionStore(
    (s) => s.updateSessionPermissions,
  );
  const unsupportedBackend = isUnsupportedSessionBackend(session);
  const mode = isDraft ? draftMode : readSynaxSessionMode(session.sessionMetadata);
  
  const pendingMode = isDraft
    ? null
    : readPendingSessionMode(session.sessionMetadata);
  const modeSwitchDeferred = isSessionModeSwitchDeferred(session, {
    hasPendingPermissions,
    hasPendingInteractions,
  });
  const modeEnabled = !changingMode && canSwitchSessionMode(session);
  const incompatibleModel = unsupportedBackend ||
    (backendId === "native" && Boolean(providerId?.endsWith("-acp")));
  
  const unavailableModelNotice = unavailableModel
    ? zh
      ? `所选模型 ${unavailableModel.providerId ? `${unavailableModel.providerId}/` : ""}${unavailableModel.modelId} 当前不可用，请重新选择模型。`
      : `Selected model ${unavailableModel.providerId ? `${unavailableModel.providerId}/` : ""}${unavailableModel.modelId} is unavailable right now. Choose another model.`
    : null;

  const handleModeChange = async (next: AgentSessionMode) => {
    if (!modeEnabled)
      throw new Error(
        zh ? "当前会话不支持切换模式" : "This session cannot change its work mode",
      );
    setError(null);
    if (isDraft && !readCreatedDraft()) {
      setDraftMode(next);
      rememberLastComposerMode(next);
      return;
    }
    setChangingMode(true);
    try {
      await updateSessionMode(session?.id ?? readCreatedDraft()!.id, next);
      if (isDraft) setDraftMode(next);
      
      
      rememberLastComposerMode(next);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      setChangingMode(false);
    }
  };

  const handlePermissionTierChange = useCallback(
    async (tier: SynaxPermissionTier) => {
      if (sessionId) {
        await updateSessionPermissions(sessionId, { permissionTier: tier });
        
        void scopedConversation?.refresh();
      }
      if (!sessionId) setDraftPermissionTier(tier);
      
      rememberPermissionTier(tier);
    },
    [
      scopedConversation,
      sessionId,
      setDraftPermissionTier,
      updateSessionPermissions,
    ],
  );
  const handleSubagentsEnabledChange = useCallback(
    async (enabled: boolean) => {
      if (sessionId) {
        await updateSessionPermissions(sessionId, {
          permissionOverrides: { task: enabled ? "allow" : "deny" },
        });
      } else {
        setDraftSubagentsEnabled(enabled);
        try {
          localStorage.setItem("synax-subagents-enabled", String(enabled));
        } catch {
        }
      }
    },
    [sessionId, updateSessionPermissions],
  );

  const handleSubmit = useCallback(async (launch?: QuickActionLaunch) => {
    if (capability !== "chat") return;
    if (unavailableModelNotice) {
      setError(unavailableModelNotice);
      return;
    }
    const typed = content.trim();
    const attachedLaunch: QuickActionLaunch | undefined = pendingQuickAction
      ? {
          actionId: pendingQuickAction.actionId,
          text: pendingQuickAction.text,
          skillIds: pendingQuickAction.skillIds,
          mode: pendingQuickAction.mode,
        }
      : undefined;
    const effectiveLaunch = launch ?? attachedLaunch;
    
    const promptAction = effectiveLaunch
      ? findQuickAction(effectiveLaunch.actionId)
      : undefined;
    const promptPart = promptAction?.kind === "launch" && effectiveLaunch
      ? quickActionPromptPart(promptAction, effectiveLaunch, locale)
      : undefined;
    const message = typed;
    
    const hasFileReference = references.some((reference) => reference.kind === "file");
    if (!launch && pendingQuickAction?.requiresInput && !typed && !media.items.length && !hasFileReference) {
      setError(zh
        ? `先补充：${pendingQuickAction.hint ?? "任务所需信息"}，再发送。`
        : `Add ${pendingQuickAction.hint ?? "the required details"} before sending.`);
      return;
    }
    if (
      (!message && !promptPart && !media.items.length) ||
      media.blocked ||
      readSubmitting() ||
      editingQueue ||
      submitLock.current === viewScope.current ||
      changingMode ||
      incompatibleModel ||
      compacting ||
      (isGenerating && !queueWhileGenerating)
    )
      return;
    const submittedScope = viewScope.current;
    const submittedVersion = submitVersion.current;
    if (submittedScope.key !== viewResetKey) return;
    const isCurrent = () =>
      mounted.current && viewScope.current === submittedScope && submitVersion.current === submittedVersion;
    
    const submittedWhileFocused = document.hasFocus();
    
    const sentDraft = {
      content: typed,
      references,
      quickAction: promptAction && effectiveLaunch
        ? quickActionAttachment(promptAction, effectiveLaunch, locale)
        : pendingQuickAction,
      skillIds,
      media: media.items,
    };
    setError(null);
    setSubmitting(true);
    submitLock.current = submittedScope;
    setContent("");
    media.detach();
    setReferences([]);
    setPendingQuickAction(null);
    const textParts = [
      ...(message ? [{ type: "text" as const, text: message }] : []),
      ...(promptPart ? [promptPart] : []),
    ];
    if (isDraft) {
      setSkillIds([]);
      setStarting({
        scope: submittedScope,
        message: {
          content: message,
          contentParts: [...textParts, ...media.parts],
          references,
          uploadingFiles: sentDraft.media.filter(item => !item.asset && !item.text).map(item => item.file.name),
        },
      });
    }
    let openedSessionId: string | undefined;
    const model = formatModelReference(providerId, modelId);
    try {
      const uploaded = media.hasPendingUploads()
        ? await media.waitForUploads(sentDraft.media)
        : media.submitPayload(sentDraft.media);
      if (submitVersion.current !== submittedVersion) return;
      const attachedSkillIds = pendingQuickAction?.skillIds ?? [];
      const activeSkillIds = launch?.skillIds ?? [...new Set([...skillIds, ...attachedSkillIds])];
      
      const mountSkillsPerTurn = (!isDraft || Boolean(readCreatedDraft())) && activeSkillIds.length > 0;
      
      const contentParts = [...textParts, ...uploaded.parts];
      const body = {
        message,
        contentParts: promptPart !== undefined || uploaded.parts.length > 0 ? contentParts : undefined,
        model,
        reasoningEffort,
        references,
        ...(mountSkillsPerTurn ? { skillIds: activeSkillIds } : {}),
      };
      if (isDraft) {
        const created =
          readCreatedDraft() ??
          (await submitSessionDraft(projectId, {
            ...body,
            backendId: "native",
            skillIds: activeSkillIds.length ? activeSkillIds : undefined,
            permissionTier,
            permissionOverrides: { task: subagentsEnabled ? "allow" : "deny" },
            mode: launch?.mode ?? draftMode,
            
            prompt: message || promptPart?.text,
            gitWorkspace,
          }));
        if (isCurrent()) rememberCreatedDraft(created);
        const sending = sendSessionMessage(created.id, body);
        if (isCurrent()) {
          openedSessionId = created.id;
          sessionComposerSubmitting.update(composerDraftScope(projectId, created.id), () => true);
          clearDraftComposer(projectId);
          setSubmitting(false);
          markSubmitted(created.id);
          navigate(sessionPath(projectId, created.id), {
            state: {
              focusComposer: submittedWhileFocused && document.hasFocus() ? created.id : undefined,
            },
          });
        }
        await sending;
        if (!openedSessionId) markSubmitted(created.id);
        if (isCurrent()) rememberCreatedDraft(null);
      } else {
        await submitOrEnqueueSessionInput(session.id, body);
        if (submitVersion.current === submittedVersion) markSubmitted(session.id);
      }
    } catch (error) {
      if (submitVersion.current !== submittedVersion) return;
      const message = error instanceof Error ? error.message : String(error);
      if (openedSessionId) {
        const openedScope = composerDraftScope(projectId, openedSessionId);
        sessionComposerError.update(openedScope, () => message);
        sessionComposerText.update(openedScope, current => current || sentDraft.content);
        sessionComposerReferences.update(openedScope, current => current?.length ? current : sentDraft.references);
        sessionComposerSkills.update(openedScope, current => current?.length ? current : sentDraft.skillIds);
        sessionComposerQuickAction.update(openedScope, current => current ?? sentDraft.quickAction);
        if (sentDraft.media.length) mediaDraftItems.update(openedScope, current => [...sentDraft.media, ...(current ?? [])]);
      } else if (!isDraft || isCurrent()) {
        setError(message);
        
        const newDraft = readContent();
        if (!newDraft.trim()) setContent(sentDraft.content);
        else if (!isDraft && sentDraft.content) setContent(sentDraft.content + "\n\n" + newDraft);
        if (!readReferences().length) setReferences(sentDraft.references);
        if (!readSkillIds().length) setSkillIds(sentDraft.skillIds);
        setPendingQuickAction(sentDraft.quickAction);
        media.reattach(sentDraft.media);
      }
      if (!isCurrent() && (!openedSessionId || useAgentSessionStore.getState().selectedSessionId !== openedSessionId))
        useNotificationStore.getState().push({
          type: "error",
          message: `${zh ? "后台会话提交失败" : "Background session submission failed"}: ${message}`,
        });
    } finally {
      if (submitVersion.current === submittedVersion) {
        if (openedSessionId) {
          sessionComposerSubmitting.update(composerDraftScope(projectId, openedSessionId), () => false);
        } else {
          if (isDraft && mounted.current) setStarting(current => current?.scope === submittedScope ? null : current);
          setSubmitting(false);
        }
        if (submitLock.current === submittedScope) submitLock.current = null;
      }
    }
  }, [
    capability,
    media,
    readContent,
    readReferences,
    readSkillIds,
    readSubmitting,
    setContent,
    setReferences,
    setSkillIds,
    setPendingQuickAction,
    setSubmitting,
    setError,
    zh,
    locale,
    viewResetKey,
    content,
    submitting,
    pendingQuickAction,
    editingQueue,
    changingMode,
    incompatibleModel,
    unavailableModelNotice,
    isGenerating,
    queueWhileGenerating,
    backendId,
    providerId,
    modelId,
    reasoningEffort,
    skillIds,
    permissionTier,
    subagentsEnabled,
    references,
    isDraft,
    projectId,
    draftMode,
    gitWorkspace,
    submitSessionDraft,
    sendSessionMessage,
    markSubmitted,
    navigate,
    readCreatedDraft,
    rememberCreatedDraft,
    submitOrEnqueueSessionInput,
    session,
  ]);

  const modelRef = formatModelReference(providerId, modelId);
  const contextUsage = readSessionContextUsage(session, modelId, modelRef);
  const commands = useComposerCommands({
    onAttachFiles: media.add,
    onOpenSideChat,
    projectId,
    sessionId,
    backendId,
    model: modelRef,
    contextUsage,
    quickActions: availableQuickActions,
    onQuickActionAttach: (action) => {
      const launch = buildQuickActionLaunch(action, { locale });
      if (!launch) return;
      const attachment = quickActionAttachment(action, launch, locale);
      if (!attachment) return;
      setPendingQuickAction(attachment);
      setError(null);
    },
    content,
    setContent,
    references,
    setReferences,
    mode,
    pendingMode,
    modeEnabled,
    modeSwitchDeferred,
    onModeChange: handleModeChange,
    allowSubagents: !session?.parentSessionId,
    compactDisabled:
      Boolean(scopedConversation) ||
      compacting ||
      isGenerating ||
      submitting ||
      !session ||
      !["completed", "failed", "cancelled", "interrupted"].includes(
        session.status,
      ),
    disabled:
      submitting ||
      editingQueue ||
      changingMode ||
      compacting ||
      (isGenerating && !queueWhileGenerating),
  });

  
  const handoffCancel = useRef<(() => void) | null>(null);
  const recoveredQueueDraft = useQueuedInputDraftStore((state) =>
    sessionId ? state.drafts[sessionId] : undefined,
  );

  const draftScopeRef = useRef({ isDraft, projectId });
  const resyncSessionRef = useRef(sessionId);
  const queueSessionRef = useRef<string | undefined>(undefined);
  const queueLoaderRef = useRef(loadInputQueue);
  const savedDraftRef = useRef<{
    projectId: string;
    content: string;
    submitting: boolean;
  } | null>(null);
  const savedContextRef = useRef<{
    projectId: string;
    partsKey: string;
    references: TurnReference[];
    submitting: boolean;
    hydrated: boolean;
    uploading: boolean;
  } | null>(null);
  const hydrationRef = useRef({ signature: null as string | null, token: 0 });
  const appliedQueueDraftRef = useRef<object | null>(null);

  






  const syncComposerState = (node: HTMLDivElement | null) => {
    if (!node) return;

    
    
    if (viewScope.current.key !== viewResetKey)
      viewScope.current = { key: viewResetKey };

    
    
    const previousDraftScope = draftScopeRef.current;
    if (
      previousDraftScope.isDraft &&
      (!isDraft || previousDraftScope.projectId !== projectId)
    )
      flushDraftComposerSaves();
    draftScopeRef.current = { isDraft, projectId };

    if (resyncSessionRef.current !== sessionId) {
      resyncSessionRef.current = sessionId;
      resyncedStaleWaitingRef.current = false;
    }
    
    
    if (
      !isDraft &&
      sessionId &&
      session?.status === "waiting_permission" &&
      !hasPendingPermissions &&
      !resyncedStaleWaitingRef.current
    ) {
      resyncedStaleWaitingRef.current = true;
      if (scopedConversation) void scopedConversation.refresh();
      else void refreshSessions();
    }

    if (
      queueSessionRef.current !== sessionId ||
      queueLoaderRef.current !== loadInputQueue
    ) {
      queueSessionRef.current = sessionId;
      queueLoaderRef.current = loadInputQueue;
      if (sessionId) void loadInputQueue(sessionId);
    }

    if (isDraft) {
      
      const savedDraft = savedDraftRef.current;
      if (
        !savedDraft ||
        savedDraft.projectId !== projectId ||
        savedDraft.content !== content ||
        savedDraft.submitting !== submitting
      ) {
        savedDraftRef.current = { projectId, content, submitting };
        if (submitting) flushDraftComposerSaves();
        else if (!content) saveDraftComposer(projectId, content);
        else scheduleDraftComposerSave(projectId, content);
      }

      
      
      const savedContext = savedContextRef.current;
      if (
        !savedContext ||
        savedContext.projectId !== projectId ||
        savedContext.partsKey !== contextPartsKey ||
        savedContext.references !== references ||
        savedContext.submitting !== submitting ||
        savedContext.hydrated !== draftMediaHydrated ||
        savedContext.uploading !== media.uploading
      ) {
        savedContextRef.current = {
          projectId,
          partsKey: contextPartsKey,
          references,
          submitting,
          hydrated: draftMediaHydrated,
          uploading: media.uploading,
        };
        if (!submitting && draftMediaHydrated && !media.uploading)
          saveDraftComposerContext(projectId, {
            parts: JSON.parse(contextPartsKey) as RuntimeContentPart[],
            references,
          });
      }

      
      
      
      const hydrationSignature = `${projectId}\u0000${submitting}\u0000${media.items.length}`;
      if (hydrationRef.current.signature !== hydrationSignature) {
        hydrationRef.current.signature = hydrationSignature;
        const token = ++hydrationRef.current.token;
        if (!submitting) {
          if (media.items.length) setDraftMediaHydrated(true);
          else {
            const cached = loadDraftComposerContext(projectId).parts;
            if (!cached.length) setDraftMediaHydrated(true);
            else {
              setDraftMediaHydrated(false);
              restoreDraftMedia(cached)
                .then((items) => {
                  if (hydrationRef.current.token === token)
                    media.restore(items);
                })
                .finally(() => {
                  if (hydrationRef.current.token === token)
                    setDraftMediaHydrated(true);
                });
            }
          }
        }
      }
    } else if (hydrationRef.current.signature !== null) {
      
      
      hydrationRef.current.signature = null;
      hydrationRef.current.token += 1;
    }

    
    if (
      !scopedConversation &&
      sessionId &&
      location.state?.focusComposer === sessionId &&
      workspaceParams.get("session") === sessionId &&
      focusedRouteSessionRef.current !== location.key
    ) {
      focusedRouteSessionRef.current = location.key;
      const input = commands.inputRef.current;
      const active = document.activeElement;
      
      
      const forward =
        document.hasFocus() &&
        !input?.closest('[hidden], [inert], [aria-hidden="true"]') &&
        (!active ||
          active === document.body ||
          active === document.documentElement ||
          active === input ||
          !(active instanceof Node && active.isConnected));
      const { focusComposer: _focus, ...state } = location.state;
      navigate(
        {
          pathname: location.pathname,
          search: location.search,
          hash: location.hash,
        },
        { replace: true, state },
      );
      
      handoffCancel.current?.();
      handoffCancel.current = forward
        ? focusComposerEditorSoon(commands.inputRef)
        : null;
    }

    
    
    if (
      sessionId &&
      recoveredQueueDraft &&
      appliedQueueDraftRef.current !== recoveredQueueDraft &&
      !content.trim() &&
      !media.items.length &&
      !references.length &&
      !submitting &&
      !changingMode
    ) {
      appliedQueueDraftRef.current = recoveredQueueDraft;
      const { item, attachments } = recoveredQueueDraft;
      setContent(item.message);
      media.restore(attachments);
      setReferences(item.references ?? []);
      if (item.reasoningEffort) setReasoningEffort(item.reasoningEffort);
      if (item.model && backendId === "native") {
        const separator = item.model.indexOf("/");
        if (separator > 0)
          setSelection({
            providerId: item.model.slice(0, separator),
            modelId: item.model.slice(separator + 1),
          });
      }
      useQueuedInputDraftStore.getState().clear(sessionId, item.id);
      commands.inputRef.current?.focus();
    }
  };

  



  const attachComposerRoot = useCallback((node: HTMLDivElement | null) => {
    mounted.current = Boolean(node);
    if (node) return;
    hydrationRef.current.token += 1;
    handoffCancel.current?.();
    handoffCancel.current = null;
    const scope = draftScopeRef.current;
    if (scope.isDraft) flushDraftComposerSaves();
    if (scope.isDraft && submitLock.current)
      clearDraftComposer(scope.projectId);
  }, []);

  const editQueuedInput = async (item: QueuedInput) => {
    if (
      !sessionId ||
      submitting ||
      changingMode ||
      content.trim() ||
      media.items.length ||
      references.length ||
      recoveredQueueDraft ||
      editLock.current === viewScope.current
    )
      return;
    const scope = viewScope.current;
    editLock.current = scope;
    setEditingQueue(true);
    try {
      const attachments = await prepareQueuedMedia(item.contentParts);
      await removeQueuedInput(sessionId, item.id);
      useQueuedInputDraftStore
        .getState()
        .save(sessionId, { item, attachments });
    } catch (error) {
      void loadInputQueue(sessionId);
      throw error;
    } finally {
      if (editLock.current === scope) editLock.current = null;
      setEditingQueue(false);
    }
  };

  const handleStop = useCallback(() => {
    if (!session) return;
    const stoppedVersion = ++submitVersion.current;
    submitLock.current = null;
    setSubmitting(false);
    setStarting(null);
    void cancelSessionRun(session.id).catch((error: unknown) => {
      if (submitVersion.current === stoppedVersion && !submitLock.current)
        setError(error instanceof Error ? error.message : String(error));
    });
  }, [cancelSessionRun, session, setError, setSubmitting]);

  
  const isResumable = isSessionResumable(session) && !compacting;
  const handleResume = useCallback(() => {
    if (!session) return;
    
    if (content.trim() || media.parts.length) {
      void handleSubmit();
      return;
    }
    setError(null);
    
    void resumeSession(session.id).catch((error: unknown) => {
      setError(error instanceof Error ? error.message : String(error));
    });
  }, [session, content, media, handleSubmit, resumeSession, setError]);

  const allowedReasoningEfforts = providerId
    ? effectiveReasoningEfforts(globalConfig, providerId)
    : undefined;
  const isCentered = layout === "centered" && !startingMessage;
  const isFocusRail = layout === "focusRail";

  const focusComposerInput = () => requestAnimationFrame(() => requestAnimationFrame(() => {
    const input = commands.inputRef.current;
    if (!input?.isConnected) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }));

  const attachQuickActionAttachment = (attachment: QuickActionAttachment) => {
    if (submitting || changingMode || editingQueue || capability !== "chat") return;
    setPendingQuickAction(attachment);
    setError(null);
    focusComposerInput();
  };

  
  const stageOrSendQuickAction = (action: QuickAction, launch: QuickActionLaunch) => {
    if (submitting || changingMode || editingQueue || capability !== "chat") return;
    if (pendingQuickAction) {
      const attachment = quickActionAttachment(action, launch, locale);
      if (attachment) attachQuickActionAttachment(attachment);
      return;
    }
    setError(null);
    if (isDraft) {
      setSkillIds(launch.skillIds);
      setLaunchingActionId(launch.actionId);
    }
    void handleSubmit(launch).finally(() => {
      if (isDraft) setLaunchingActionId(null);
    });
  };

  const runQuickAction = (launch: QuickActionLaunch) => {
    if (!isDraft) return;
    const action = findQuickAction(launch.actionId);
    if (!action) return;
    stageOrSendQuickAction(action, launch);
  };

  
  const selectQuickAction = (action: QuickAction, availableSkillIds?: readonly string[]) => {
    if (submitting || changingMode || editingQueue || capability !== "chat") return;
    const launch = buildQuickActionLaunch(action, { locale });
    if (!launch) return;
    const restricted = restrictQuickActionSkills(action, launch, locale, availableSkillIds);
    if (action.kind === "launch" && action.policy === "compose") {
      const attachment = quickActionAttachment(action, restricted, locale);
      if (attachment) attachQuickActionAttachment(attachment);
      return;
    }
    stageOrSendQuickAction(action, restricted);
  };

  const dismissQuickAction = () => {
    setPendingQuickAction(null);
    setError(null);
    focusComposerInput();
  };

  
  const goalOfSession =
    session?.sessionMetadata?.mode === "goal" ? readGoalState(session.sessionMetadata) : null;
  const composerPlaceholder = compacting
    ? zh ? "正在压缩上下文…" : "Compacting context…"
    : pendingQuickAction
      ? pendingQuickAction.requiresInput
        ? pendingQuickAction.placeholder ?? t("sessionComposePlaceholder")
        : zh ? "可直接发送，或补充上下文后发送…" : "Send now, or add context…"
      : mode === "goal"
        ? goalOfSession
          ? t(GOAL_PLACEHOLDER[goalOfSession.status])
          : t("goalPlaceholderNoGoal")
        : t("sessionComposePlaceholder");
  const attachedActionReady = pendingQuickAction
    ? !pendingQuickAction.requiresInput ||
      Boolean(content.trim()) ||
      media.items.length > 0 ||
      references.some((reference) => reference.kind === "file")
    : false;
  const quickActionBar = pendingQuickAction ? (
    <QuickActionAttachmentBar attachment={pendingQuickAction} locale={locale}
      ready={attachedActionReady} onDismiss={dismissQuickAction} />
  ) : null;

  const composerMode: "chat" | "goal" | "super" =
    backendId !== "native"
      ? "chat"
      : pendingMode ??
        (mode === "goal" || mode === "super" ? mode : "chat");
  const pendingMark = pendingMode !== null && pendingMode !== mode;
  const composerModeMark =
    composerMode === "goal"
      ? {
          icon: <Goal size={14} aria-hidden="true" />,
          label: zh ? "目标模式" : "Goal mode",
        }
      : composerMode === "super"
        ? {
            icon: <Zap size={14} aria-hidden="true" />,
            label: zh ? "Super 编码" : "Super mode",
          }
        : pendingMark
          ? {
              icon: <MessageCircle size={14} aria-hidden="true" />,
              label: zh ? "对话模式" : "Chat mode",
            }
          : null;
  const composerModeMarkHint = composerModeMark
    ? composerMode === "goal" && goalOfSession
      ? t(GOAL_MODE_MARK[goalOfSession.status])
      : `${composerModeMark.label} · ${zh ? "下条消息生效" : "next message"}`
    : undefined;

  const composer = (
    <AgentComposer
      optimizationScope={viewKey}
      media={media}
      sessionId={sessionId ?? undefined}
      commands={commands}
      placeholder={composerPlaceholder}
      welcomePlaceholderDelay={isCentered && !pendingQuickAction ? welcomePlaceholderDelay(t("sessionDraftTitle")) : undefined}
      quickActions={capability === "chat" && !scopedConversation ? availableQuickActions : undefined}
      onQuickActionSelect={selectQuickAction}
      attachedActionReady={attachedActionReady}
      onOverlayOpenChange={setOverlayOpen}
      modeControl={
        <div className="flex items-center gap-1">
          {composerModeMark && (
            <span
              role="img"
              aria-label={composerModeMark.label}
              title={composerModeMarkHint}
              className="agent-composer-mode-mark"
              data-mode={composerMode}
              data-pending={pendingMark ? "true" : undefined}
            >
              {composerModeMark.icon}
            </span>
          )}
        </div>
      }
      projectId={projectId}
      backendId={backendId}
      content={content}
      onContentChange={setContent}
      onSubmit={() => void handleSubmit()}
      onCreateMediaSession={async (prompt) => {
        if (backendId !== "native") throw new Error("媒体生成仅支持原生执行后端。");
        if (scopedConversation) throw new Error(zh ? "侧边聊天使用对话模型" : "Choose a chat model for side chat");
        if (session) return session.id;
        const existingDraft = readCreatedDraft();
        if (existingDraft) return existingDraft.id;
        const created = await submitSessionDraft(projectId, {
          message: prompt,
          prompt,
          backendId,
          mode: "chat",
          mediaGeneration: providerId && modelId && capability !== "chat"
            ? { providerId, modelId, capability }
            : undefined,
          permissionTier,
          permissionOverrides: { task: subagentsEnabled ? "allow" : "deny" },
          gitWorkspace,
        });
        rememberCreatedDraft(created);
        markSubmitted(created.id);
        return created.id;
      }}
      onMediaSubmitted={(id) => {
        if (isDraft) {
          rememberCreatedDraft(null);
          clearDraftComposer(projectId);
          navigate(sessionPath(projectId, id));
        }
      }}
      onStop={handleStop}
      isGenerating={isGenerating}
      isResumable={isResumable}
      onResume={isResumable ? handleResume : undefined}
      defaultExpanded={isCentered}
      providerId={providerId}
      modelId={modelId}
      contextUsage={contextUsage}
      capability={capability}
      onModelSelect={(selection) => {
        if (scopedConversation && selection.capability !== "chat") {
          setError(zh ? "侧边聊天使用对话模型" : "Choose a chat model for side chat");
          return;
        }
        if (backendId !== "native") {
          setError(
            zh
              ? "此会话的执行引擎已移除，请新建 Synax 会话。"
              : "This execution engine has been removed. Start a new Synax session.",
          );
          return;
        }
        setSelection({
          providerId: selection.providerId,
          modelId: selection.modelId,
          capability: selection.capability,
        });
      }}
      providers={providers}
      globalConfig={globalConfig}
      skillIds={skillIds}
      onSkillIdsChange={setSkillIds}
      subagentsEnabled={subagentsEnabled}
      onSubagentsEnabledChange={(enabled) => void handleSubagentsEnabledChange(enabled)}
      reasoningEffort={reasoningEffort}
      onReasoningEffortChange={setReasoningEffort}
      allowedReasoningEfforts={allowedReasoningEfforts}
      permissionTier={permissionTier}
      permissionControl={scopedConversation ? <span className="agent-dock-composer-chip text-xs" title={zh ? "与主会话相同的读写权限；需要审批的操作在这里确认" : "Same read/write permissions as the main session; approvals happen here"}>{zh ? "同主会话" : "Same as main"}</span> : undefined}
      onPermissionTierChange={handlePermissionTierChange}
      disabled={
        unsupportedBackend ||
        submitting ||
        editingQueue ||
        changingMode ||
        compacting ||
        (isGenerating && !queueWhileGenerating)
      }
      submitting={submitting}
      editWhileSubmitting={submitting && queueWhileGenerating && !editingQueue && !changingMode}
      steerWhileGenerating={busySendStrategy === "steer" && Boolean(session?.activeRunId) && !skillIds.length && !references.some(ref => ref.kind !== "file") && !pendingQuickAction?.skillIds?.length}
      queueWhileGenerating={
        queueWhileGenerating && !submitting && !editingQueue && !changingMode
      }
    />
  );

  
  const gitActions = session && !scopedConversation ? <ComposerGitActions
    session={session}
    projectId={projectId}
    inline
    sessionBusy={submitting || changingMode || editingQueue || Boolean(session?.activeRunId)}
    ensureSession={async () => session}
    onOpenConversation={(id) => {
      void refreshSessions();
      navigate(sessionPath(projectId, id));
    }}
  /> : null;

  
  const composerTopRow = gitActions ? (
    <div className="agent-session-action-row flex min-w-0 flex-wrap items-center">
      {gitActions}
    </div>
  ) : null;

  const composerShell = (
    <div
      ref={syncComposerState}
      className="agent-session-controls w-full"
      data-composer-mode={composerMode}
      data-composer-mode-pending={pendingMark ? pendingMode : undefined}
      data-composer-submitting={submitting ? "true" : "false"}
    >
      {error && (
        <p data-error-toast="off" role="alert" className="agent-composer-notice">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{composerErrorText(error, locale)}</span>
          <button
            type="button"
            className="agent-composer-notice__dismiss"
            aria-label={zh ? "关闭提示" : "Dismiss"}
            title={zh ? "关闭提示" : "Dismiss"}
            onClick={() => setError(null)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </p>
      )}
      {incompatibleModel && (
        <p data-error-toast="off" role="alert" className="agent-composer-notice">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{unsupportedBackend
            ? (zh ? "此会话使用的执行后端已移除。历史记录仍可查看，请新建 Synax 会话继续。" : "This session's execution backend has been removed. Its history remains available; start a new Synax session to continue.")
            : (zh ? "请选择当前后端的模型；切换执行后端需新建会话。" : "Choose a model for this backend; start a new session to change backends.")}</span>
        </p>
      )}
      {unavailableModelNotice && (
        <p data-error-toast="off" role="alert" className="agent-composer-notice">
          <AlertCircle size={15} aria-hidden="true" />
          <span>{unavailableModelNotice}</span>
        </p>
      )}
      {scopedConversation && scopedPermissions && <AgentQuickApproval
        permissions={scopedPermissions} onReply={scopedConversation.replyPermission} />}
      {session && !hasPendingInteractions && (
        <AgentInteractionPanel
          key={`interactions-${session.id}`}
          session={session}
          compact
        />
      )}
      {commands.menu}
      {sessionId && (
        <InputQueueStrip
          key={`input-queue-${sessionId}`}
          items={queuedInputs}
          pendingItems={pendingQueueItems}
          onEdit={editQueuedInput}
          editDisabledReason={
            submitting || editingQueue || changingMode
              ? zh
                ? "请稍候"
                : "Please wait"
              : content.trim() ||
                  media.items.length ||
                  references.length ||
                  recoveredQueueDraft
                ? zh
                  ? "请先发送或清空输入框"
                  : "Send or clear the current draft first"
                : undefined
          }
          onReorder={(itemId, toIndex) =>
            moveQueuedInput(sessionId, itemId, { toIndex })
          }
          onRemove={(itemId) => removeQueuedInput(sessionId, itemId)}
          onForce={(itemId) => forceQueuedInput(sessionId, itemId)}
        />
      )}
      <div className="relative w-full">
        { }
        <div className="agent-session-composer-rail">
          {isDraft && !startingMessage && (
            <div className="workspace-hill-anchor workspace-hill-row">
              {
}
              <NewSessionWorkspacePicker
                projectId={projectId}
                disabled={submitting || Boolean(createdDraft)}
              />
              <GitWorkspacePicker
                variant="hill"
                projectId={projectId}
                value={gitWorkspace ?? { kind: "default" }}
                rootId={preselectedRootId}
                disabled={submitting || Boolean(createdDraft)}
                onChange={chooseGitWorkspace}
              />
            </div>
          )}
          <div
            className={`agent-session-composer-shell agent-dock-shell w-full flex flex-col items-center${isCentered ? " agent-session-composer-shell--draft" : ""}`}
            data-has-media={hasMediaInput ? "true" : "false"}
            data-multiline="true"
          >
            {session && goalOfSession ? (
              <GoalBar key={session.id} session={session} goal={goalOfSession} onStop={cancelSessionRun} />
            ) : null}
            <div
              className="agent-dock-shell-content agent-composer-ask-switch"
              data-ask-active={
                hasPendingInteractions ? "true" : "false"
              }
            >
              <div
                className="agent-composer-input-slot"
                aria-hidden={hasPendingInteractions}
                inert={hasPendingInteractions ? true : undefined}
              >
                {composer}
              </div>
              {session && hasPendingInteractions && (
                <div className="agent-composer-ask-slot">
                  <AgentInteractionPanel session={session} dock />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  if (startingMessage) {
    return (
      <div ref={attachComposerRoot} className="flex min-h-0 flex-1 flex-col">
        <StartingSessionTranscript message={startingMessage} />
        <div className="agent-command-rail-inner">
          <div className="relative mx-auto w-full min-w-0 max-w-3xl">{composerShell}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={attachComposerRoot}
      className={
        isCentered
          ? `agent-session-composer--centered ${isDraft ? "agent-session-composer--home" : ""} flex flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6 sm:py-10`
          : isFocusRail
            ? "agent-session-composer agent-session-composer--focus-rail w-full shrink-0"
            : "agent-session-composer agent-session-composer--footer shrink-0 px-4 pb-4 pt-2"
      }
    >
      {isCentered ? (
        <NewSessionScene key={viewKey} home={isDraft}>
          {isDraft ? <HomeFeaturePanel locale={locale} onLaunch={runQuickAction}
            onAttach={attachQuickActionAttachment} launchingId={launchingActionId}
            launchDisabled={submitting || changingMode || editingQueue || capability !== "chat"} />
            : <NewSessionWelcome finish={Boolean(content)} />}
          <div className="session-welcome-composer w-full min-w-0">
            <div data-welcome-enter="">{composerTopRow}{quickActionBar}{composerShell}</div>
          </div>
        </NewSessionScene>
      ) : (
        <div className="relative mx-auto w-full min-w-0 max-w-3xl">
          {composerTopRow}
          {statusSlot}
          {quickActionBar}
          {composerShell}
        </div>
      )}
    </div>
  );
}
