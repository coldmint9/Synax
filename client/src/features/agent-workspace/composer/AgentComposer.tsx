import "./composerEditorHost.css";
import { Button } from "@/shared/ui/ui/Button";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { WelcomeTypewriter } from "../WelcomeTypewriter";
import { useInputOptimization } from "./useInputOptimization";
import {
  composerHistoryScope,
  EMPTY_HISTORY_CURSOR,
  readComposerHistory,
  recallComposerInput,
  recordComposerInput,
  type ComposerHistoryCursor,
} from "./composerInputHistory";
import {
  MediaAttachButton,
  MediaDraftPreview,
} from "../../media/MediaDraftControls";
import type { MediaDraft } from "../../media/useMediaDraft";
import {
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type KeyboardEvent,
} from "react";
import { ArrowUp, Play, WandSparkles, Undo2 } from "@/shared/ui/icons";
import { Square } from "lucide-react";
import type { ProviderDef } from "../../../shared/contracts/config";
import type { GlobalConfig } from "../../../shared/contracts/config";
import type { ReasoningEffort } from "../../../shared/contracts/config";
import { useLocale } from "../../../shared/hooks/useLocale";
import type { QuickAction } from "../../quick-actions/quickActions";
import { ComposerAttachMenu } from "./ComposerAttachMenu";
import { ComposerTextarea } from "./ComposerTextarea";
import { ComposerModelPicker } from "./ComposerModelPicker";
import { ComposerContextRing } from "./ComposerContextRing";
import {
  ComposerEffortPicker,
  type ComposerReasoningEffort,
} from "./ComposerEffortPicker";
import { ComposerPermissionPicker } from "./ComposerPermissionPicker";
import {
  formatModelReference,
  type AgentModelSelection,
} from "./modelSelection";
import type { SynaxPermissionTier } from "./composerTypes";
import { useMediaGenerationModels } from "../../media/MediaGenerationControls";
import { ImageGenerationInput } from "../../media/ImageGenerationInput";
import { VideoGenerationInput } from "../../media/VideoGenerationInput";
import { mediaJobInput, mediaOperationFor } from "../../media/mediaSubmission";
import { apiRequest } from "../../../adapters/transport/origin";
import { acquirePoller } from "../../../shared/core/scheduler";
import { createFrameCoalescer } from "../../../shared/core/dom";
import { useStaleResource } from "../../../shared/lib/staleResource";
import type { MediaJob, MediaJobStatus, ModelCapability } from "../../../shared/contracts/media-generation";
import type { ComposerContextUsage } from "../contextUsage";

export interface ComposerCommands {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onInput: (value: string, cursor: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  header: ReactNode;
  trigger: ReactNode;
  handlesAttachments?: boolean;
  open: boolean;
  listId: string;
  activeId?: string;
}


const LARGE_PASTE_CHARS = 1000;


const TERMINAL_MEDIA_STATUSES: readonly MediaJobStatus[] = [
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
];


const ALL_REASONING_EFFORT_LEVELS: ReasoningEffort[] = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

interface Props {
  optimizationScope?: string;
  media?: MediaDraft;
  sessionId?: string;
  commands?: ComposerCommands;
  
  backendId?: string;
  modelControl?: ReactNode;
  
  contextUsage?: ComposerContextUsage | null;
  modeControl?: ReactNode;
  placeholder?: string;
  
  welcomePlaceholderDelay?: number;
  projectId: string;
  content: string;
  onContentChange: (value: string) => void;
  onSubmit: () => void;
  onCreateMediaSession?: (prompt: string) => Promise<string>;
  onMediaSubmitted?: (sessionId: string) => void;
  onStop?: () => void;
  isGenerating?: boolean;
  
  isResumable?: boolean;
  onResume?: () => void;
  providerId: string | null;
  modelId: string | null;
  capability?: ModelCapability;
  onModelSelect: (selection: AgentModelSelection) => void;
  providers: ProviderDef[];
  globalConfig: GlobalConfig | null;
  skillIds: string[];
  onSkillIdsChange: (ids: string[]) => void;
  
  quickActions?: readonly QuickAction[];
  onQuickActionSelect?: (action: QuickAction, availableSkillIds?: readonly string[]) => void;
  
  attachedActionReady?: boolean;
  subagentsEnabled: boolean;
  onSubagentsEnabledChange: (enabled: boolean) => void;
  reasoningEffort: ComposerReasoningEffort;
  onReasoningEffortChange: (effort: ComposerReasoningEffort) => void;
  
  allowedReasoningEfforts?: ReasoningEffort[];
  permissionControl?: ReactNode;
  permissionTier: SynaxPermissionTier;
  onPermissionTierChange: (tier: SynaxPermissionTier) => void | Promise<void>;
  disabled?: boolean;
  submitting?: boolean;
  onOverlayOpenChange?: (open: boolean) => void;
  
  queueWhileGenerating?: boolean;
  steerWhileGenerating?: boolean;
  editWhileSubmitting?: boolean;
  
  defaultExpanded?: boolean;
}

export function AgentComposer({
  optimizationScope,
  commands,
  modelControl,
  contextUsage,
  backendId,
  modeControl,
  placeholder,
  welcomePlaceholderDelay,
  projectId,
  media,
  sessionId,
  content,
  onContentChange,
  onSubmit,
  onCreateMediaSession,
  onMediaSubmitted,
  onStop,
  isGenerating = false,
  isResumable = false,
  onResume,
  providerId,
  modelId,
  capability = "chat",
  onModelSelect,
  providers,
  globalConfig,
  skillIds,
  onSkillIdsChange,
  quickActions,
  onQuickActionSelect,
  attachedActionReady = false,
  subagentsEnabled,
  onSubagentsEnabledChange,
  reasoningEffort,
  onReasoningEffortChange,
  allowedReasoningEfforts,
  permissionTier,
  permissionControl,
  onPermissionTierChange,
  disabled,
  submitting = false,
  onOverlayOpenChange,
  queueWhileGenerating = false,
  steerWhileGenerating = false,
  editWhileSubmitting = false,
  defaultExpanded = false,
}: Props) {
  const { t, locale } = useLocale();
  const mediaMode = capability === "image_generation" ? "image" : capability === "video_generation" ? "video" : "chat";
  
  const keepChatEditorFocusable =
    mediaMode === "chat" && !queueWhileGenerating && (submitting || isGenerating);
  const editorReadOnly = keepChatEditorFocusable && !editWhileSubmitting;
  const mediaDraftKey = JSON.stringify([projectId, sessionId ?? 'draft', providerId, modelId, capability]);
  const readMediaParameters = useCallback((): Record<string, string | number | boolean> => {
    try {
      const saved = JSON.parse(localStorage.getItem(`synax-media-draft:${mediaDraftKey}`) ?? '{}') as Record<string, unknown>;
      return Object.fromEntries(Object.entries(saved).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))) as Record<string, string | number | boolean>;
    } catch { return {}; }
  }, [mediaDraftKey]);
  const [mediaDraft, setMediaDraft] = useState(() => ({ key: mediaDraftKey, values: readMediaParameters() }));
  const mediaParameters = mediaDraft.key === mediaDraftKey ? mediaDraft.values : readMediaParameters();
  const setMediaParameters = useCallback((values: Record<string, string | number | boolean>) => {
    setMediaDraft({ key: mediaDraftKey, values });
    try { localStorage.setItem(`synax-media-draft:${mediaDraftKey}`, JSON.stringify(values)); } catch {  }
  }, [mediaDraftKey]);
  const [submittingMedia, setSubmittingMedia] = useState(false);
  const mediaSubmitLock = useRef(false);
  const mediaKey = useRef<string | null>(null);
  const mediaSignature = useRef<string | null>(null);
  const mediaCatalog = useMediaGenerationModels(mediaMode);
  const selectedMediaModel = mediaCatalog.models.find((item) => item.providerId === providerId && item.modelId === modelId);
  const mediaOperation = mediaMode === "chat" ? undefined : mediaOperationFor(selectedMediaModel, mediaMode, Boolean(media?.parts.some((part) => part.type === 'image')));
  
  
  const mediaScope = JSON.stringify([sessionId ?? null, providerId, modelId, mediaMode]);
  const mediaScopeRef = useRef(mediaScope);
  mediaScopeRef.current = mediaScope;
  const committedMediaScope = useRef(mediaScope);
  const [mediaJobState, setMediaJobState] = useState<{ scope: string; job: MediaJob } | null>(null);
  const [mediaErrorState, setMediaErrorState] = useState<{ scope: string; message: string } | null>(null);
  
  
  const mediaJobs = useStaleResource<MediaJob[]>(
    `media-jobs:${sessionId ?? ""}`,
    useCallback(() => {
      const id = sessionId;
      if (!id) return Promise.resolve<MediaJob[]>([]);
      return apiRequest<{ jobs: MediaJob[] }>(
        `/api/agent-runtime/sessions/${encodeURIComponent(id)}/media-jobs`,
        { silent: true },
      ).then(({ jobs }) => jobs);
    }, [sessionId]),
    Boolean(sessionId) && mediaMode !== "chat",
  );
  const remoteMediaJob =
    mediaMode === "chat"
      ? undefined
      : mediaJobs.data?.find(
          (job) =>
            job.input.providerId === providerId &&
            job.input.modelId === modelId,
        );
  const mediaJob =
    mediaJobState && mediaJobState.scope === mediaScope
      ? mediaJobState.job
      : remoteMediaJob;
  const remoteMediaError =
    mediaMode !== "chat" && mediaJobs.error
      ? mediaJobs.error instanceof Error
        ? mediaJobs.error.message
        : String(mediaJobs.error)
      : null;
  const mediaError =
    mediaErrorState && mediaErrorState.scope === mediaScope
      ? mediaErrorState.message
      : remoteMediaError;
  const setMediaJob = useCallback((job: MediaJob) => {
    setMediaJobState({ scope: mediaScopeRef.current, job });
  }, []);
  const setMediaError = useCallback((message: string | null) => {
    if (message === null) setMediaErrorState(null);
    else setMediaErrorState({ scope: mediaScopeRef.current, message });
  }, []);
  const submitMedia = useCallback(async () => {
    if (mediaSubmitLock.current || mediaMode === 'chat' || !media) return;
    mediaSubmitLock.current = true;
    setSubmittingMedia(true);
    setMediaError(null);
    try {
      const uploaded = media.hasPendingUploads()
        ? await media.waitForUploads()
        : { parts: media.parts, itemIds: media.items.map((item) => item.id) };
      const parts = uploaded.parts;
      const signature = JSON.stringify([providerId, modelId, mediaMode, content, parts, mediaParameters]);
      const key = mediaSignature.current === signature ? mediaKey.current : null;
      const input = mediaJobInput(selectedMediaModel, mediaMode, content, parts, mediaParameters, key ?? crypto.randomUUID());
      mediaKey.current = input.idempotencyKey;
      mediaSignature.current = signature;
      const targetSessionId = sessionId ?? await onCreateMediaSession?.(input.prompt);
      if (!targetSessionId) throw new Error('无法创建媒体会话。');
      const { job } = await apiRequest<{ job: MediaJob }>(`/api/agent-runtime/sessions/${encodeURIComponent(targetSessionId)}/media-jobs`, {
        method: 'POST', body: JSON.stringify(input),
      });
      mediaKey.current = null;
      mediaSignature.current = null;
      setMediaJob(job);
      if (targetSessionId !== sessionId) {
        try {
          const key = JSON.stringify([projectId, targetSessionId, providerId, modelId, capability]);
          localStorage.setItem(`synax-media-draft:${key}`, JSON.stringify(mediaParameters));
        } catch {  }
      }
      onContentChange('');
      media.clear(uploaded.itemIds);
      onMediaSubmitted?.(targetSessionId);
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : String(error));
    } finally {
      mediaSubmitLock.current = false;
      setSubmittingMedia(false);
    }
  }, [sessionId, projectId, providerId, modelId, capability, onCreateMediaSession, onMediaSubmitted, selectedMediaModel, mediaMode, media, content, mediaParameters, onContentChange]);
  const retryMedia = useCallback(async () => {
    if (!mediaJob || !sessionId || mediaSubmitLock.current || !['failed', 'cancelled', 'unknown'].includes(mediaJob.status)) return;
    mediaSubmitLock.current = true;
    setSubmittingMedia(true);
    setMediaError(null);
    try {
      const { projectId: _projectId, ...originalInput } = mediaJob.input;
      const { job } = await apiRequest<{ job: MediaJob }>(`/api/agent-runtime/sessions/${encodeURIComponent(sessionId)}/media-jobs`, {
        method: 'POST', body: JSON.stringify({ ...originalInput, idempotencyKey: crypto.randomUUID() }),
      });
      setMediaJob(job);
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : String(error));
    } finally {
      mediaSubmitLock.current = false;
      setSubmittingMedia(false);
    }
  }, [mediaJob, sessionId]);
  
  
  
  const mediaJobId = mediaJob?.id;
  const mediaJobPolling = Boolean(
    mediaJob &&
      sessionId &&
      mediaJob.sessionId === sessionId &&
      !TERMINAL_MEDIA_STATUSES.includes(mediaJob.status),
  );
  const mediaJobPollRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !mediaJobPolling || !mediaJobId || !sessionId)
        return undefined;
      const jobUrl = `/api/agent-runtime/sessions/${encodeURIComponent(sessionId)}/media-jobs/${encodeURIComponent(mediaJobId)}`;
      
      
      const pollScope = mediaScopeRef.current;
      return acquirePoller(
        `media-job:${sessionId}:${mediaJobId}`,
        3000,
        () => {
          void apiRequest<{ job: MediaJob }>(jobUrl, { silent: true })
            .then(({ job }) => {
              if (mediaScopeRef.current !== pollScope) return;
              setMediaJob(job);
            })
            .catch((error) =>
              setMediaError(
                error instanceof Error ? error.message : String(error),
              ),
            );
        },
        { immediate: true },
      );
    },
    [mediaJobId, mediaJobPolling, sessionId],
  );
  const cancelMedia = useCallback(() => {
    if (!mediaJob || !sessionId) return;
    void apiRequest<{ job: MediaJob }>(`/api/agent-runtime/sessions/${encodeURIComponent(sessionId)}/media-jobs/${mediaJob.id}/cancel`, { method: 'POST' })
      .then(({ job }) => setMediaJob(job))
      .catch((error) => setMediaError(error instanceof Error ? error.message : String(error)));
  }, [mediaJob, sessionId]);
  const inputPlaceholder = placeholder ?? t("agentPlaceholder");

  const optimization = useInputOptimization({
    scope: optimizationScope ?? JSON.stringify([projectId, sessionId ?? null]),
    projectId,
    content,
    model: formatModelReference(providerId, modelId),
    backendId: backendId ?? "native",
    onContentChange,
  });
  const localTextareaRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = commands?.inputRef ?? localTextareaRef;
  const isComposingRef = useRef(false);
  const composerScope = JSON.stringify([projectId, sessionId ?? null]);
  const compositionScopeRef = useRef<string | null>(null);
  
  const imeBlurredScopeRef = useRef<string | null>(null);
  const suppressEnterRef = useRef(false);
  const historyCursorRef = useRef<ComposerHistoryCursor>(EMPTY_HISTORY_CURSOR);
  const historyCaretRef = useRef<number | null>(null);
  
  const editorNodeRef = useRef<HTMLTextAreaElement | null>(null);
  
  const heightLayoutRef = useRef({
    expandedLayout: false,
    isMultiline: false,
    isSessionComposer: false,
    defaultExpanded: false,
  });
  
  const heightSyncRef = useRef<ReturnType<typeof createFrameCoalescer> | null>(
    null,
  );
  if (heightSyncRef.current === null) {
    heightSyncRef.current = createFrameCoalescer(() => {
      const el = editorNodeRef.current;
      if (!el) return;
      const layout = heightLayoutRef.current;
      if (!layout.expandedLayout) {
        el.style.height = "";
        return;
      }
      if (!layout.isSessionComposer && layout.defaultExpanded && !layout.isMultiline) {
        el.style.height = "";
        return;
      }
      const maxHeight = layout.isSessionComposer || layout.defaultExpanded ? 192 : 128;
      el.style.height = "0px";
      el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    });
  }

  
  const resetHistoryBrowsing = useCallback(() => {
    historyCursorRef.current = EMPTY_HISTORY_CURSOR;
  }, []);

  
  
  const historyScopeRef = useRef(composerScope);
  if (historyScopeRef.current !== composerScope) {
    historyScopeRef.current = composerScope;
    resetHistoryBrowsing();
  }

  




  const attachEditor = useCallback(
    (node: HTMLTextAreaElement | null) => {
      textareaRef.current = node;
      editorNodeRef.current = node;
      if (node && defaultExpanded) node.focus();
    },
    [defaultExpanded, textareaRef],
  );

  const submitFromComposer = useCallback(() => {
    if (submitting) return;
    recordComposerInput(
      composerHistoryScope(projectId, sessionId ?? null),
      content,
    );
    resetHistoryBrowsing();
    if (!sessionId && mediaMode === "chat")
      textareaRef.current?.focus({ preventScroll: true });
    onSubmit();
  }, [content, mediaMode, onSubmit, projectId, resetHistoryBrowsing, sessionId, submitting, textareaRef]);

  const recallComposerHistory = useCallback(
    (direction: -1 | 1, current: string): string | null => {
      const recalled = recallComposerInput(
        readComposerHistory(composerHistoryScope(projectId, sessionId ?? null)),
        historyCursorRef.current,
        direction,
        current,
      );
      if (!recalled) return null;
      historyCursorRef.current = recalled.cursor;
      return recalled.content;
    },
    [projectId, sessionId],
  );

  const handleHistoryKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
        return false;
      const el = event.currentTarget;
      if (el.selectionStart !== el.selectionEnd) return false;
      const caret = el.selectionStart;
      
      if (event.key === "ArrowUp") {
        if (el.value.slice(0, caret).includes("\n")) return false;
      } else if (el.value.slice(caret).includes("\n")) return false;
      const recalled = recallComposerHistory(
        event.key === "ArrowUp" ? -1 : 1,
        el.value,
      );
      if (recalled === null) return false;
      event.preventDefault();
      historyCaretRef.current = recalled.length;
      onContentChange(recalled);
      commands?.onInput(recalled, recalled.length);
      return true;
    },
    [commands, onContentChange, recallComposerHistory],
  );
  const isMultiline = content.includes("\n");
  const isSessionComposer = Boolean(modeControl);
  const expandedLayout = isSessionComposer || defaultExpanded || isMultiline;

  const handleCompositionStart = useCallback(() => {
    compositionScopeRef.current = composerScope;
    imeBlurredScopeRef.current = null;
    isComposingRef.current = true;
  }, [composerScope]);

  const handleCompositionEnd = useCallback(() => {
    isComposingRef.current = false;
    
    suppressEnterRef.current = true;
    window.setTimeout(() => {
      suppressEnterRef.current = false;
      compositionScopeRef.current = null;
    }, 20);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (editorReadOnly) {
        if (e.key === "Enter") e.preventDefault();
        return;
      }
      if (
        isComposingRef.current ||
        suppressEnterRef.current ||
        e.nativeEvent.isComposing ||
        e.keyCode === 229
      )
        return;
      if (commands?.onKeyDown(e)) return;
      if (handleHistoryKeyDown(e)) return;
      if (e.key !== "Enter" || e.shiftKey) return;
      e.preventDefault();
      if (disabled && !queueWhileGenerating) return;
      if (
        (!content.trim() && !media?.items.length && !attachedActionReady) ||
        Boolean(media?.blocked) ||
        (mediaMode !== "chat" && (!selectedMediaModel || submittingMedia || Boolean(mediaJob && !['succeeded', 'failed', 'cancelled', 'unknown'].includes(mediaJob.status))))
      )
        return;
      if (mediaMode === "chat") submitFromComposer();
      else void submitMedia();
    },
    [
      editorReadOnly,
      selectedMediaModel,
      submittingMedia,
      mediaJob,
      mediaMode,
      submitMedia,
      media,
      content,
      commands,
      disabled,
      attachedActionReady,
      handleHistoryKeyDown,
      isGenerating,
      queueWhileGenerating,
      submitFromComposer,
    ],
  );

  
  heightLayoutRef.current = {
    expandedLayout,
    isMultiline,
    isSessionComposer,
    defaultExpanded,
  };

  







  const commitProbe = (node: HTMLSpanElement | null) => {
    if (!node) return;
    optimization.sync();
    const el = editorNodeRef.current;
    
    const caret = historyCaretRef.current;
    if (caret !== null) {
      historyCaretRef.current = null;
      if (el) {
        const position = Math.min(caret, el.value.length);
        el.setSelectionRange(position, position);
      }
    }
    if (
      compositionScopeRef.current &&
      compositionScopeRef.current !== composerScope &&
      imeBlurredScopeRef.current !== composerScope
    ) {
      
      
      imeBlurredScopeRef.current = composerScope;
      el?.blur();
      isComposingRef.current = false;
    }
    heightSyncRef.current?.schedule();
    const levels =
      allowedReasoningEfforts && allowedReasoningEfforts.length > 0
        ? allowedReasoningEfforts
        : ALL_REASONING_EFFORT_LEVELS;
    if (!levels.includes(reasoningEffort)) {
      const fallback: ReasoningEffort = levels.includes("high")
        ? "high"
        : (levels[0] ?? "high");
      if (fallback !== reasoningEffort) onReasoningEffortChange(fallback);
    }
    if (committedMediaScope.current !== mediaScope) {
      
      
      committedMediaScope.current = mediaScope;
      mediaKey.current = null;
      mediaSignature.current = null;
      setMediaJobState(null);
      setMediaErrorState(null);
    }
  };

  
  const teardownProbe = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node) return undefined;
      return () => {
        optimization.dispose();
        heightSyncRef.current?.cancel();
      };
    },
    [optimization.dispose],
  );

  const compositionProps = {
    onCompositionStart: handleCompositionStart,
    onCompositionEnd: handleCompositionEnd,
  };

  const resumeMode = mediaMode === "chat" && !isGenerating && isResumable && Boolean(onResume);
  
  const hasInput = Boolean(content.trim() || media?.items.length || attachedActionReady);
  const queueMode = mediaMode === "chat" && isGenerating && queueWhileGenerating && hasInput;
  const stopMode = mediaMode === "chat" && isGenerating && !queueMode;
  const sendDisabled =
    (disabled && !queueWhileGenerating) ||
    !hasInput ||
    Boolean(media?.blocked) ||
    (mediaMode !== "chat" &&
      (!selectedMediaModel || submittingMedia || Boolean(mediaJob && !['succeeded', 'failed', 'cancelled', 'unknown'].includes(mediaJob.status))));
  const mediaInputProps = {
    selected: selectedMediaModel,
    parameters: mediaParameters,
    onParameters: setMediaParameters,
    job: mediaJob,
    error: mediaError,
    onCancel: () => { void cancelMedia(); },
    onRetry: () => { void (mediaJob ? retryMedia() : submitMedia()); },
    media,
  };
  const mediaInput = mediaMode === 'image'
    ? <ImageGenerationInput {...mediaInputProps} operation={mediaOperation as 'text-to-image' | 'image-to-image' | undefined} />
    : mediaMode === 'video'
      ? <VideoGenerationInput {...mediaInputProps} operation={mediaOperation as 'text-to-video' | 'image-to-video' | undefined} />
      : null;
  const busySendLabel = steerWhileGenerating
    ? (locale === "zh" ? "引导下一步" : "Guide the next step")
    : t("inputQueueSend");
  const actionButton = (
    <Button
      size="md"
      iconOnly
      variant="ghost"
      type="button"
      aria-label={queueMode ? busySendLabel : t(stopMode ? "agentStop" : resumeMode ? "sessionResume" : "agentSend")}
      title={queueMode ? busySendLabel : undefined}
      aria-busy={!stopMode && (submitting || submittingMedia)}
      data-queue-ready={queueMode && !sendDisabled ? "true" : undefined}
      className={`agent-dock-composer-chip agent-dock-composer-action ${stopMode ? "agent-dock-composer-stop" : "agent-dock-composer-send"} ms-auto inline-flex size-8 shrink-0 items-center justify-center !rounded-full transition-colors disabled:cursor-not-allowed`}
      disabled={stopMode ? !onStop : submitting || submittingMedia || (resumeMode ? disabled : sendDisabled)}
      onClick={stopMode ? onStop : resumeMode ? onResume : mediaMode === "chat" ? submitFromComposer : () => { void submitMedia(); }}
    >
      {stopMode ? (
        <Square size={12} fill="currentColor" />
      ) : submitting || submittingMedia ? (
        <LoadingIcon size={15} />
      ) : resumeMode ? (
        <Play size={13} fill="currentColor" />
      ) : (
        <ArrowUp size={15} />
      )}
    </Button>
  );

  const optimizeLabel =
    locale === "zh" ? "优化输入" : "Optimize input";
  const undoLabel = locale === "zh" ? "撤销优化" : "Undo optimization";
  const optimizationButtons = (
    <>
      {optimization.canUndo && (
        <button
          type="button"
          aria-label={undoLabel}
          title={undoLabel}
          onClick={() => {
            optimization.undo();
            textareaRef.current?.focus();
          }}
          disabled={disabled && !queueWhileGenerating}
          className="agent-dock-composer-chip inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
        >
          <Undo2 size={15} />
        </button>
      )}
      <button
        type="button"
        aria-label={optimizeLabel}
        title={
          optimization.pending
            ? locale === "zh"
              ? "正在优化…"
              : "Optimizing…"
            : optimizeLabel
        }
        aria-busy={optimization.pending}
        disabled={
          !content.trim() ||
          optimization.pending ||
          Boolean(disabled && !queueWhileGenerating)
        }
        onClick={() => void optimization.optimize()}
        className="agent-dock-composer-chip inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
      >
        {optimization.pending ? (
          <LoadingIcon size={15} />
        ) : (
          <WandSparkles size={15} />
        )}
      </button>
    </>
  );

  const controlsDisabled = expandedLayout && !isSessionComposer
    ? disabled
    : disabled && !queueWhileGenerating;
  const attachMenu = (
    <ComposerAttachMenu
      skillsDisabled={Boolean(backendId && backendId !== "native")}
      projectId={projectId}
      skillIds={skillIds}
      onSkillIdsChange={onSkillIdsChange}
      quickActions={quickActions}
      onQuickActionSelect={onQuickActionSelect}
      subagentsEnabled={subagentsEnabled}
      onSubagentsEnabledChange={onSubagentsEnabledChange}
      disabled={controlsDisabled}
      onOverlayOpenChange={onOverlayOpenChange}
    />
  );
  const permissions = permissionControl ?? (
    <ComposerPermissionPicker
      sessionId={sessionId}
      value={permissionTier}
      onChange={onPermissionTierChange}
    />
  );
  const settings = (
    <>
      <ComposerContextRing usage={contextUsage ?? null} />
      {modelControl ?? (
        <ComposerModelPicker
          backendId={backendId}
          globalConfig={globalConfig}
          providers={providers}
          providerId={providerId}
          modelId={modelId}
          capability={expandedLayout ? undefined : capability}
          onSelect={onModelSelect}
          disabled={controlsDisabled}
          onOverlayOpenChange={onOverlayOpenChange}
        />
      )}

      <ComposerEffortPicker
        effort={reasoningEffort}
        allowed={allowedReasoningEfforts}
        modelLabel={modelId}
        onChange={onReasoningEffortChange}
        disabled={controlsDisabled}
        onOverlayOpenChange={onOverlayOpenChange}
      />
    </>
  );

  const toolbar = (
    <>
      <div className="agent-dock-composer-leading contents">
        {media && !commands?.handlesAttachments && (
          
          <MediaAttachButton media={media} />
        )}
        {commands?.trigger ?? attachMenu}

        {permissions}
        {mediaInput}
        {modeControl}
      </div>
      <div className="agent-dock-composer-settings contents">
        {settings}
      </div>
      <div className="agent-dock-composer-actions contents">
        {optimizationButtons}
        {actionButton}
      </div>
    </>
  );

  const editorSize = isSessionComposer
    ? "min-h-12 max-h-48"
    : defaultExpanded && !isMultiline
      ? "min-h-[5.5rem] max-h-48"
      : "min-h-[1.5rem] max-h-32";
  const editor = (
    <ComposerTextarea
      ref={attachEditor}
      value={content}
      onChange={(e) => {
        if (editorReadOnly) return;
        if (
          compositionScopeRef.current &&
          compositionScopeRef.current !== composerScope
        ) {
          e.target.value = content;
          return;
        }
        resetHistoryBrowsing();
        onContentChange(e.target.value);
        commands?.onInput(e.target.value, e.target.selectionStart);
      }}
      onSelect={(e) =>
        commands?.onInput(
          e.currentTarget.value,
          e.currentTarget.selectionStart,
        )
      }
      aria-autocomplete={commands ? "list" : undefined}
      aria-controls={commands?.open ? commands.listId : undefined}
      aria-activedescendant={
        commands?.open ? commands.activeId : undefined
      }
      onKeyDown={handleKeyDown}
      {...compositionProps}
      placeholder={expandedLayout && welcomePlaceholderDelay !== undefined ? undefined : inputPlaceholder}
      aria-label={t("agentPlaceholder")}
      disabled={disabled && !queueWhileGenerating && !keepChatEditorFocusable}
      readOnly={editorReadOnly}
      rows={isSessionComposer ? 2 : defaultExpanded && !isMultiline ? 4 : 1}
      className={expandedLayout
        ? `px-0.5 leading-relaxed ${editorSize}`
        : "min-h-[1.25rem] max-h-[1.25rem] flex-1 self-center px-0 leading-[1.25rem]"}
    />
  );

  return (
    <div
      ref={mediaJobPollRef}
      className="agent-dock-composer w-full"
      onDragOver={(e) => {
        if (media && e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (media && e.dataTransfer.files.length) {
          e.preventDefault();
          media.add(Array.from(e.dataTransfer.files));
        }
      }}
      onPaste={(e) => {
        const pastedText = e.clipboardData.getData("text/plain");
        const hasFiles = e.clipboardData.files.length > 0;
        
        if (media && pastedText.length > LARGE_PASTE_CHARS && !hasFiles) {
          e.preventDefault();
          media.addText(pastedText);
          return;
        }
        if (media && hasFiles) {
          media.add(Array.from(e.clipboardData.files));
          if (!pastedText) e.preventDefault();
        }
      }}
      data-session-controls={modeControl ? "true" : undefined}
      data-multiline={expandedLayout ? "true" : undefined}
      data-expanded={defaultExpanded ? "true" : undefined}
    >
      <span hidden ref={teardownProbe} />
      <span hidden ref={commitProbe} />
      {media && <MediaDraftPreview media={media} />}
      {expandedLayout ? (
        <div className="contents">
          {commands?.header}
          <div
            key="editor"
            className={
              welcomePlaceholderDelay !== undefined
                ? "welcome-editor"
                : "composer-editor-host"
            }
          >
            {editor}
            {welcomePlaceholderDelay !== undefined && (
              <div
                className="welcome-editor-hint"
                aria-hidden="true"
                hidden={Boolean(content)}
              >
                <WelcomeTypewriter
                  text={inputPlaceholder}
                  delay={welcomePlaceholderDelay}
                  finish={Boolean(content)}
                  decorative
                />
              </div>
            )}
          </div>
          <div className="agent-dock-composer-toolbar flex items-center gap-1.5">
            {toolbar}
          </div>
        </div>
      ) : (
        <div className="agent-dock-composer-inline flex h-11 items-center gap-1.5 px-1.5 pl-2.5">
          {attachMenu}
          {permissions}
          {mediaInput}
          {modeControl}
          <div key="editor" className="contents">
            {editor}
          </div>
          {settings}
          {optimizationButtons}
          {actionButton}
        </div>
      )}
      {optimization.error && (
        <p role="alert" className="px-3 py-1 text-xs text-danger">
          {optimization.error}
        </p>
      )}
      {optimization.notice && (
        <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
          {optimization.notice}
        </p>
      )}
    </div>
  );
}
