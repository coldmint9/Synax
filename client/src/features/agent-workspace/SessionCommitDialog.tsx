import { Tooltip } from "@/shared/ui/ui/Tooltip";
import {
  Dialog,
  DialogContent,
  DialogCloseButton,
  DialogHeader,
  DialogIcon,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from "@/shared/ui/ui/Dialog";
import { Input, TextArea } from "@/shared/ui/ui/Field";
import { Button } from "@/shared/ui/ui/Button";
import { Checkbox } from "@/shared/ui/ui/Toggle";
import { AppSelect } from "../../shared/ui/AppSelect";
import { AlertCircle, CheckCircle2, Info, WandSparkles, X } from "@/shared/ui/icons";
import { GitBranch, GitCommit } from "lucide-react";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  agentRuntimeApi,
  type SessionGitBranches,
  type SessionGitCommitResult,
} from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { useConfig } from "../settings/useConfig";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { sessionRuntimeSelection } from "./sessionRuntimeSelection";
import {
  buildAgentModelOptions,
  formatModelReference,
} from "./composer/modelSelection";
import {
  pickCommitMessageModel,
  useCommitModelPreference,
} from "./commitMessageModelPreference";
import { modelOptionLabel } from "../settings/lib/providerPresets";
import { startBackgroundCommit } from "./backgroundCommit";
import {
  createFrameCoalescer,
  type FrameCoalescer,
} from "../../shared/core/dom";

const EMPTY_RUNS: import("../../adapters/transport/agentRuntime").AgentRun[] = [];
const EMPTY_STEPS: import("../../adapters/transport/agentRuntime").AgentRunStep[] = [];

const noSnapshot = () => null;

interface Props {
  isOpen: boolean;
  sessionId: string | null;
  projectId: string;
  rootId?: string;
  rootName?: string;
  branch: string;
  changedFiles: number;
  repositories?: CommitRepositoryOption[];
  onClose: () => void;
  onCommitted: (result: SessionGitCommitResult) => void;
}

interface CommitRepositoryOption {
  rootId: string;
  name: string;
  branch: string;
  changedFiles: unknown[];
  status?: string;
}






export function SessionCommitDialog({
  isOpen,
  sessionId,
  projectId,
  rootId,
  rootName,
  branch,
  changedFiles,
  repositories,
  onClose,
  onCommitted,
}: Props) {
  const { t, locale } = useLocale();
  const { globalConfig, providers } = useConfig(projectId);
  const apiModels = useMemo(
    () => buildAgentModelOptions(globalConfig, providers).apiModels,
    [globalConfig, providers],
  );
  const session = useAgentSessionStore((state) =>
    state.sessions.find((item) => item.id === sessionId),
  );
  const runs = useAgentSessionStore((state) =>
    state.selectedSessionId === sessionId
      ? state.runs
      : (state.sessionDetailCache[sessionId ?? ""]?.runs ?? EMPTY_RUNS),
  );
  const steps = useAgentSessionStore((state) =>
    state.selectedSessionId === sessionId
      ? state.steps
      : (state.sessionDetailCache[sessionId ?? ""]?.steps ?? EMPTY_STEPS),
  );
  const sessionModel = sessionRuntimeSelection(session, runs, steps).model;
  const remembered = useCommitModelPreference(
    (state) => state.byProject[projectId] ?? null,
  );
  const remember = useCommitModelPreference((state) => state.remember);
  const selectedModel = pickCommitMessageModel(
    apiModels,
    sessionModel,
    remembered,
  );
  const selectedModelRef = selectedModel
    ? formatModelReference(selectedModel.providerId, selectedModel.modelId)
    : null;
  const repositoryOptions = useMemo(
    () =>
      (repositories ?? []).filter(
        (repository) =>
          (repository.status === undefined || repository.status === "ready") &&
          repository.changedFiles.length > 0,
      ),
    [repositories],
  );
  const [targetRootId, setTargetRootId] = useState<string | undefined>(rootId);
  
  
  
  const lastRootId = useRef(rootId);
  if (rootId !== lastRootId.current) {
    lastRootId.current = rootId;
    if (rootId) setTargetRootId(rootId);
  }
  if (repositoryOptions.length) {
    const stillCommitable =
      targetRootId !== undefined &&
      repositoryOptions.some((repository) => repository.rootId === targetRootId);
    if (!stillCommitable) {
      const nextRootId = rootId ?? repositoryOptions[0].rootId;
      if (nextRootId !== targetRootId) setTargetRootId(nextRootId);
    }
  }
  const selectedRepository = repositoryOptions.find(
    (repository) => repository.rootId === targetRootId,
  );
  const activeBranch = selectedRepository?.branch ?? branch;
  const activeChangedFiles = selectedRepository?.changedFiles.length ?? changedFiles;
  const activeRootName = selectedRepository?.name ?? rootName;
  const detached = !activeBranch || activeBranch === "HEAD";
  const [message, setMessage] = useState("");
  const [branchName, setBranchName] = useState("");
  const [selectedBranch, setSelectedBranch] = useState(activeBranch);
  const [branchData, setBranchData] = useState<SessionGitBranches | null>(null);
  const [branchLoading, setBranchLoading] = useState(false);
  const canSelectBranches = typeof agentRuntimeApi.listSessionBranches === "function";
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [submitting, setSubmitting] = useState<"commit" | "push" | null>(null);
  const [error, setError] = useState<string | null>(null);
  
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<SessionGitCommitResult | null>(null);
  const [generating, setGenerating] = useState(false);
  const streamController = useRef<AbortController | null>(null);
  const priorMessage = useRef("");
  const generation = useRef(0);
  const locked = useRef(false);
  const pendingMessage = useRef<{ request: number; text: string } | null>(null);
  const messageFrame = useRef<FrameCoalescer | null>(null);
  if (messageFrame.current === null)
    messageFrame.current = createFrameCoalescer(() => {
      const pending = pendingMessage.current;
      pendingMessage.current = null;
      if (pending && pending.request === generation.current)
        setMessage(pending.text);
    });

  
  
  
  const branchSelectionKey = `${targetRootId ?? ""}\u0000${activeBranch}`;
  const lastBranchSelectionKey = useRef(branchSelectionKey);
  if (lastBranchSelectionKey.current !== branchSelectionKey) {
    lastBranchSelectionKey.current = branchSelectionKey;
    setSelectedBranch(activeBranch);
    setBranchName("");
    setBranchData(null);
  }

  
  
  
  const formKey = `${isOpen ? "1" : "0"}\u0000${sessionId ?? ""}\u0000${projectId}\u0000${targetRootId ?? ""}`;
  const lastFormKey = useRef(formKey);
  if (lastFormKey.current !== formKey) {
    lastFormKey.current = formKey;
    generation.current += 1;
    locked.current = false;
    setMessage("");
    setBranchName("");
    setIncludeUntracked(true);
    setGenerating(false);
    setError(null);
    setNotice(null);
    setResult(null);
    setSubmitting(null);
  }

  const subscribeFormLifetime = useCallback(() => {
    return () => {
      generation.current += 1;
      streamController.current?.abort();
      streamController.current = null;
      messageFrame.current?.cancel();
      pendingMessage.current = null;
      locked.current = false;
    };
  }, [isOpen, sessionId, projectId, targetRootId]);
  useSyncExternalStore(subscribeFormLifetime, noSnapshot, noSnapshot);

  
  
  const subscribeBranches = useCallback(() => {
    if (!isOpen || !sessionId || !targetRootId) return () => {};
    const listBranches = agentRuntimeApi.listSessionBranches;
    if (typeof listBranches !== "function") return () => {};
    let active = true;
    setBranchLoading(true);
    void listBranches(sessionId, targetRootId)
      .then((data) => {
        if (!active) return;
        setBranchData(data);
        setSelectedBranch(data.current || activeBranch);
      })
      .catch(() => {
        if (active) setBranchData(null);
      })
      .finally(() => {
        if (active) setBranchLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, sessionId, targetRootId, activeBranch]);
  useSyncExternalStore(subscribeBranches, noSnapshot, noSnapshot);

  const cancelGeneration = () => {
    if (!streamController.current) return;
    generation.current += 1;
    streamController.current.abort();
    streamController.current = null;
    messageFrame.current?.cancel();
    pendingMessage.current = null;
    setMessage(priorMessage.current);
    setGenerating(false);
    setNotice(null);
  };

  const generate = async (): Promise<string | null> => {
    if (
      !sessionId ||
      !isOpen ||
      !selectedModelRef ||
      generating ||
      streamController.current ||
      locked.current
    )
      return null;
    const controller = new AbortController();
    streamController.current = controller;
    const request = ++generation.current;
    priorMessage.current = message;
    setMessage("");
    setError(null);
    setNotice(null);
    setGenerating(true);
    let accumulated = "";
    let generatedMessage: string | null = null;
    try {
      await agentRuntimeApi.streamCommitMessage(
        sessionId,
        {
          ...(targetRootId ? { rootId: targetRootId } : {}),
          ...(detached
            ? branchName.trim()
              ? { branch: branchName.trim() }
              : {}
            : selectedBranch
              ? { branch: selectedBranch }
              : {}),
          model: selectedModelRef,
          locale,
          ...(includeUntracked ? {} : { includeUntracked: false }),
        },
        (event) => {
          if (request !== generation.current || controller.signal.aborted)
            return;
          if (event.type === "delta") {
            accumulated += event.text;
            pendingMessage.current = { request, text: accumulated };
            messageFrame.current?.schedule();
          } else {
            messageFrame.current?.cancel();
            pendingMessage.current = null;
            generatedMessage = event.message;
            setMessage(event.message);
            setNotice(event.warning ?? null);
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (request !== generation.current || controller.signal.aborted) return null;
      setMessage(priorMessage.current);
      setNotice(null);
      setError(
        err instanceof Error ? err.message : t("workspaceCommitGenerateFailed"),
      );
      return null;
    } finally {
      if (request === generation.current) {
        messageFrame.current?.cancel();
        pendingMessage.current = null;
        streamController.current = null;
        setGenerating(false);
      }
    }
    return generatedMessage;
  };

  const run = async (push: boolean) => {
    if (!sessionId || !isOpen || locked.current || generating) return;
    const rawBranch = detached ? branchName : selectedBranch;
    const destinationBranch = rawBranch.trim();
    if (!destinationBranch || rawBranch !== destinationBranch) {
      setError(t("workspaceCommitBranchRequired"));
      return;
    }
    const commitMessage = message.trim();
    if (!commitMessage) {
      
      
      if (!selectedModelRef) {
        setError(t("workspaceCommitMessageRequired"));
        return;
      }
      const started = startBackgroundCommit({
        sessionId,
        ...(targetRootId ? { rootId: targetRootId } : {}),
        ...(activeRootName ? { rootName: activeRootName } : {}),
        branchLabel: destinationBranch,
        generateBranch: destinationBranch,
        ...(destinationBranch !== activeBranch
          ? { commitBranchName: destinationBranch }
          : {}),
        push,
        includeUntracked,
        model: selectedModelRef,
        locale,
        onCommitted,
      });
      if (!started) {
        setError(
          locale === "zh"
            ? "该分支已有后台提交正在进行，请稍后再试。"
            : "A background commit for this branch is already running.",
        );
        return;
      }
      cancelGeneration();
      onClose();
      return;
    }
    locked.current = true;
    const request = generation.current;
    setSubmitting(push ? "push" : "commit");
    setError(null);
    try {
      const committed = await agentRuntimeApi.commitSessionWorkspace(
        sessionId,
        {
          ...(targetRootId ? { rootId: targetRootId } : {}),
          message: commitMessage,
          ...(destinationBranch && destinationBranch !== activeBranch
            ? { branchName: destinationBranch }
            : {}),
          ...(push ? {} : { push: false }),
          ...(includeUntracked ? {} : { includeUntracked: false }),
        },
      );
      if (generation.current !== request) return;
      setResult(committed);
      onCommitted(committed);
    } catch (err) {
      if (generation.current !== request) return;
      setError(
        err instanceof Error && err.message
          ? err.message
          : push
            ? t("workspaceCommitPush")
            : t("workspaceCommitOnly"),
      );
    } finally {
      if (generation.current === request) {
        locked.current = false;
        setSubmitting(null);
      }
    }
  };

  const handleOpenChange = (open: boolean) => {
    if (!open && !submitting) {
      cancelGeneration();
      onClose();
    }
  };

  const busy = submitting !== null;
  const upstream = result?.upstream ?? result?.branch ?? activeBranch;
  const pushed = result?.pushed === true;

  return (
    <Dialog open={isOpen} onClose={() => handleOpenChange(false)}>
      <DialogContent size="sm" className="sm:max-w-lg">
          <DialogCloseButton />
          <DialogHeader>
            <DialogIcon className="bg-primary/10 text-primary">
              <GitCommit size={18} />
            </DialogIcon>
            <DialogTitle>
              {detached ? t("workspaceCommitDetachedTitle") : t("workspaceCommitTitle")}
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {activeRootName && (
              <p className="text-xs font-medium" title={activeRootName}>
                {activeRootName}
              </p>
            )}
            {result ? (
              <div
                role="status"
                className="flex items-start gap-3 rounded-lg border border-success/30 bg-success/[0.06] px-3 py-3"
              >
                <CheckCircle2
                  size={15}
                  className="mt-0.5 shrink-0 text-success"
                />
                <div className="min-w-0 space-y-1.5">
                  <p className="text-xs leading-relaxed text-foreground/90">
                    {pushed
                      ? t("workspaceCommitSuccess", {
                          sha: result.commitSha.slice(0, 8),
                        })
                      : t("workspaceCommitLocalSuccess", {
                          sha: result.commitSha.slice(0, 8),
                        })}
                  </p>
                  {!pushed ? (
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      {t("workspaceCommitLocalHint")}
                    </p>
                  ) : null}
                  <p className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
                    <GitBranch size={10} className="shrink-0" />
                    <span className="truncate font-mono">{upstream}</span>
                  </p>
                  <p
                    className="truncate font-mono text-[10px] leading-relaxed text-foreground/70"
                    title={result.message}
                  >
                    {result.message}
                  </p>
                </div>
              </div>
            ) : (
              <>
                {repositoryOptions.length > 1 && (
                  <div className="space-y-1.5">
                    <label
                      className="text-xs font-medium text-foreground/85"
                      htmlFor="session-commit-project"
                    >
                      {t("workspaceCommitProject")}
                    </label>
                    <AppSelect
                      aria-label={t("workspaceCommitProject")}
                      value={targetRootId ?? null}
                      isDisabled={busy || generating}
                      onChange={(value) => {
                        if (!value || value === targetRootId) return;
                        cancelGeneration();
                        setError(null);
                        setTargetRootId(value);
                      }}
                      options={repositoryOptions.map((repository) => ({
                        key: repository.rootId,
                        label: repository.name,
                        textValue: repository.name,
                      }))}
                    />
                  </div>
                )}

                { }
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/40 bg-secondary/40 px-3 py-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
                    <GitBranch size={11} className="shrink-0 text-primary" />
                    <span
                      className="truncate font-mono text-foreground/85"
                      title={detached ? t("workspaceCommitNoBranch") : selectedBranch}
                    >
                      {detached ? t("workspaceCommitNoBranch") : selectedBranch}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {activeChangedFiles > 0
                      ? t("workspaceCommitChangedFiles", {
                          count: activeChangedFiles,
                        })
                      : t("workspaceCommitNoChanges")}
                  </span>
                </div>

                {!detached && canSelectBranches && (
                  <div className="space-y-1.5">
                    <label
                      className="text-xs font-medium text-foreground/85"
                      htmlFor="session-commit-target-branch"
                    >
                      {t("workspaceCommitBranchTarget")}
                    </label>
                    <AppSelect
                      aria-label={t("workspaceCommitBranchTarget")}
                      value={selectedBranch || null}
                      isDisabled={busy || generating || branchLoading}
                      onChange={(value) => {
                        if (!value) return;
                        cancelGeneration();
                        setSelectedBranch(value);
                        setError(null);
                      }}
                      options={[
                        ...(branchData?.branches ?? [])
                          .filter((item) => !item.occupied)
                          .map((item) => ({ key: item.name, label: item.name })),
                        ...(!branchData?.branches.some((item) => item.name === activeBranch) && activeBranch
                          ? [{ key: activeBranch, label: activeBranch }]
                          : []),
                      ]}
                      placeholder={
                        branchLoading
                          ? t("workspaceCommitBranchLoading")
                          : t("workspaceCommitNoBranch")
                      }
                    />
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {t("workspaceCommitBranchTargetHint")}
                    </p>
                  </div>
                )}

                {detached && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="session-commit-branch"
                      className="text-xs font-medium text-foreground/85"
                    >
                      {t("workspaceCommitBranchLabel")}
                    </label>
                    <Input
                      id="session-commit-branch"
                      aria-label={t("workspaceCommitBranchLabel")}
                      value={branchName}
                      onChange={(event) => {
                        setBranchName(event.target.value);
                        setError(null);
                      }}
                      placeholder={t("workspaceCommitBranchPlaceholder")}
                      maxLength={1024}
                      disabled={busy}
                    />
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {t("workspaceCommitBranchHint")}
                    </p>
                  </div>
                )}

                { }
                <label className="flex cursor-pointer items-center gap-2 px-1 text-[11px] text-muted-foreground">
                  <Checkbox
                    checked={includeUntracked}
                    onChange={setIncludeUntracked}
                    disabled={busy}
                    aria-label={t("workspaceCommitIncludeUntracked")}
                  />
                  <span>{t("workspaceCommitIncludeUntracked")}</span>
                </label>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      className="text-xs font-medium text-foreground/85"
                      htmlFor="session-commit-message"
                    >
                      {t("workspaceCommitMessageLabel")}
                    </label>
                    <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
                      <span>{t("workspaceCommitModel")}</span>
                      <AppSelect
                        aria-label={t("workspaceCommitModel")}
                        className="max-w-44"
                        fullWidth={false}
                        value={selectedModelRef ?? null}
                        isDisabled={busy || apiModels.length === 0}
                        placeholder={t("workspaceCommitNoModel")}
                        onChange={(value) => {
                          if (!value) return;
                          cancelGeneration();
                          remember(projectId, value);
                        }}
                        options={apiModels.map((option) => ({
                          key: formatModelReference(
                            option.providerId,
                            option.modelId,
                          )!,
                          label: modelOptionLabel(
                            providers,
                            option.providerId,
                            option.label,
                          ),
                        }))}
                      />
                    </div>
                  </div>
                  <div className="relative">
                    <TextArea
                      id="session-commit-message"
                      aria-label={t("workspaceCommitMessageLabel")}
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                      placeholder={t("workspaceCommitMessagePlaceholder")}
                      rows={4}
                      disabled={generating || busy}
                      className="pr-12 text-xs"
                    />
                    { }
                    <div className="group/generate absolute right-2 top-2">
                      <Tooltip
                        delay={300}
                        content={<>{t("workspaceCommitGenerate")}</>}
                      >
                        <Button
                          iconOnly
                          variant="ghost"
                          size="sm"
                          pending={generating}
                          onClick={() => void generate()}
                          disabled={
                            !selectedModelRef || activeChangedFiles === 0 || busy
                          }
                          aria-label={t("workspaceCommitGenerate")}
                        >
                          {generating ? null : <WandSparkles size={14} />}
                        </Button>
                      </Tooltip>
                      {generating ? (
                        <Tooltip
                          delay={150}
                          content={<>{t("workspaceCommitAbortGenerating")}</>}
                        >
                          <button
                            type="button"
                            onClick={cancelGeneration}
                            aria-label={t("workspaceCommitAbortGenerating")}
                            className="absolute -bottom-1.5 -right-1.5 flex size-3.5 items-center justify-center rounded-full border border-border/70 bg-card text-muted-foreground opacity-0 shadow-sm transition-opacity duration-150 pointer-events-none hover:text-destructive focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-1 focus-visible:outline-ring group-hover/generate:pointer-events-auto group-hover/generate:opacity-100"
                          >
                            <X size={8} strokeWidth={3} />
                          </button>
                        </Tooltip>
                      ) : null}
                    </div>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {t("workspaceCommitMessageHint")}
                  </p>
                </div>

                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {t(detached ? "workspaceCommitDetachedActionHint" : "workspaceCommitActionHint")}
                </p>

                {notice ? (
                  <p
                    role="status"
                    className="flex items-start gap-2 rounded-md border border-warning/25 bg-warning/[0.05] px-3 py-2 text-[11px] leading-relaxed text-foreground/80"
                  >
                    <Info size={12} className="mt-[2px] shrink-0 text-warning" />
                    <span className="min-w-0 break-words">{notice}</span>
                  </p>
                ) : null}

                {error ? (
                  <p
                    data-error-toast="off"
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2 text-[11px] leading-relaxed text-destructive"
                  >
                    <AlertCircle size={12} className="mt-[2px] shrink-0" />
                    <span className="min-w-0 break-words">{error}</span>
                  </p>
                ) : null}
              </>
            )}
          </DialogBody>
          <DialogFooter className="flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
            {result ? (
              <Button
                variant="primary"
                size="sm"
                onClick={onClose}
                className="sm:ml-auto"
              >
                {t("workspaceCommitDone")}
              </Button>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onClose}
                  disabled={busy}
                  className="sm:mr-auto"
                >
                  {t("workspaceCommitCancel")}
                </Button>
                <div className="flex items-center justify-end gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void run(false)}
                    pending={submitting === "commit"}
                    disabled={
                      !sessionId ||
                      activeChangedFiles === 0 ||
                      submitting === "push" ||
                      generating
                    }
                  >
                    {t("workspaceCommitOnly")}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void run(true)}
                    pending={submitting === "push"}
                    disabled={
                      !sessionId ||
                      activeChangedFiles === 0 ||
                      submitting === "commit" ||
                      generating
                    }
                  >
                    {t("workspaceCommitPush")}
                  </Button>
                </div>
              </>
            )}
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
