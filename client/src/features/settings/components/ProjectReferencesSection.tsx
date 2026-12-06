import { useCallback, useRef, useState } from "react";
import { subscribeFrame } from "../../../shared/core/frameTicker";
import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { Input, Label, Field } from "@/shared/ui/ui/Field";
import { Button } from "@/shared/ui/ui/Button";
import { Plus, RefreshCw, X, Layers2 } from "@/shared/ui/icons";
import { Unlink } from "lucide-react";
import { projectApi, type ProjectWorkspace } from "../../../adapters/transport/project";
import { WorkspaceProjectSources } from "../../workspace/WorkspaceProjectSources";
import { WorkspaceProjectRow } from "../../workspace/WorkspaceProjectRow";
import {
  useWorkspaceCopy,
  workspacePathKey,
  type WorkspaceCopy,
} from "../../workspace/workspaceCopy";
import {
  isElectron,
  openDirectoryPicker,
} from "../../../adapters/electron/open-directory-picker";
import type { ProjectSummary } from "../../../shared/state/shellStore";
import { SettingsCard } from "./SettingsCard";
import { DirectoryPickerDialog } from "../../../shared/ui/directory-picker/DirectoryPickerDialog";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";

type Busy = "reload" | "add" | "browse" | `remove:${string}`;
type MessageKey = keyof WorkspaceCopy;
type Failure = { key: MessageKey; detail: string };
const errorDetail = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause ?? "");


export function ProjectReferencesSection({ projectId }: { projectId: string }) {
  return <ProjectReferencesContent key={projectId} projectId={projectId} />;
}

function ProjectReferencesContent({ projectId }: { projectId: string }) {
  const c = useWorkspaceCopy();
  const t = (key: MessageKey): string => c[key];
  const [adding, setAdding] = useState(false);
  const [workspace, setWorkspace] = useState<ProjectWorkspace | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [mode, setMode] = useState<"local" | "existing">("local");
  const [localPath, setLocalPath] = useState("");
  const [name, setName] = useState("");
  const [selectedProject, setSelectedProject] = useState("");
  const [busy, setBusy] = useState<Busy | null>("reload");
  const [error, setError] = useState<Failure | null>(null);
  const [projectsError, setProjectsError] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null);
  




  const focusAddTrigger = useCallback(() => {
    let stopFrame: (() => void) | undefined;
    const step = () => {
      stopFrame?.();
      stopFrame = undefined;
      const trigger = addTrigger.current;
      if (trigger && !trigger.disabled) trigger.focus();
    };
    stopFrame = subscribeFrame(step);
  }, []);
  const locked = useRef(false);
  const generation = useRef(0);

  
  const run = useCallback(
    async (
      action: Busy,
      failureKey: MessageKey,
      task: (isCurrent: () => boolean) => Promise<void>,
    ) => {
      if (locked.current) return;
      locked.current = true;
      const request = ++generation.current;
      const isCurrent = () => generation.current === request;
      setBusy(action);
      setError(null);
      setNotice(null);
      try {
        await task(isCurrent);
      } catch (cause) {
        if (isCurrent())
          setError({ key: failureKey, detail: errorDetail(cause) });
      } finally {
        if (isCurrent()) {
          locked.current = false;
          setBusy(null);
        }
      }
    },
    [],
  );

  const reload = useCallback(
    () =>
      run("reload", "loadError", async (isCurrent) => {
        const [rootsResult, projectsResult] = await Promise.allSettled([
          projectApi.getWorkspace(projectId),
          projectApi.listProjects(undefined, { throwOnError: true }),
        ]);
        if (!isCurrent()) return;
        if (rootsResult.status === "fulfilled") {
          setWorkspace(rootsResult.value);
        } else {
          setWorkspace(null);
          setError({
            key: "loadError",
            detail: errorDetail(rootsResult.reason),
          });
        }
        if (projectsResult.status === "fulfilled") {
          setProjects(
            projectsResult.value.items.filter(
              (project) =>
                project.id !== projectId && project.source?.localPath?.trim(),
            ),
          );
          setProjectsError(null);
        } else {
          setProjects([]);
          setProjectsError({
            key: "projectsError",
            detail: errorDetail(projectsResult.reason),
          });
        }
      }),
    [projectId, run],
  );

  
  
  
  const attachWorkspaceLoad = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      void reload();
      return () => {
        generation.current += 1;
        locked.current = false;
      };
    },
    [reload],
  );

  const selected = projects.find((project) => project.id === selectedProject);
  const primaryLocation = workspace?.roots[0]?.location;
  const candidatePath =
    mode === "local" ? localPath : (selected?.source?.localPath ?? "");
  const duplicate = workspace?.roots.some(
    (root) => workspacePathKey(root.path) === workspacePathKey(candidatePath),
  );
  const canAdd =
    Boolean(workspace) && Boolean(candidatePath.trim()) && !duplicate;

  const add = () => {
    if (!canAdd) return;
    let added = false;
    void run("add", "addError", async (isCurrent) => {
      const result = await projectApi.addReference(
        projectId,
        mode === "local"
          ? primaryLocation?.kind === "wsl"
            ? {
                location: {
                  kind: "wsl" as const,
                  distribution: primaryLocation.distribution,
                  path: localPath.trim(),
                },
                ...(name.trim() ? { name: name.trim() } : {}),
              }
            : {
                localPath: localPath.trim(),
                ...(name.trim() ? { name: name.trim() } : {}),
              }
          : { projectId: selectedProject },
      );
      if (!isCurrent()) return;
      setWorkspace(result);
      setLocalPath("");
      setName("");
      setSelectedProject("");
      setNotice("added");
      setAdding(false);
      added = true;
    }).then(() => {
      
      
      if (added) focusAddTrigger();
    });
  };

  const remove = (referenceId: string) => {
    void run(`remove:${referenceId}`, "removeError", async (isCurrent) => {
      const result = await projectApi.removeReference(projectId, referenceId);
      if (!isCurrent()) return;
      setWorkspace(result);
      setNotice("removed");
    });
  };

  const browse = () => {
    
    if (!isElectron || primaryLocation?.kind === "wsl") {
      setError(null);
      setNotice(null);
      setPickerOpen(true);
      return;
    }
    void run("browse", "browseError", async (isCurrent) => {
      const result = await openDirectoryPicker();
      if (!isCurrent() || !result) return;
      setLocalPath(result.path);
      setName((current) => current || result.name);
    });
  };

  const disabled = Boolean(busy);
  const failureText = (failure: Failure) =>
    `${t(failure.key)}: ${failure.detail || t("unknownError")}`;
  const roots = workspace?.roots ?? [];

  return (
    <SettingsCard
      title={c.manage}
      icon={Layers2}
      badge={
        <span className="workspace-count">
          {roots.length.toString().padStart(2, "0")}
        </span>
      }
      trailing={
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label={c.refresh}
            disabled={disabled}
            onClick={() => void reload()}
          >
            <RefreshCw
              size={13}
              className={busy === "reload" ? "animate-spin" : ""}
            />
          </Button>
          <Button
            ref={addTrigger}
            size="sm"
            variant="secondary"
            disabled={disabled || !workspace}
            onClick={() => {
              setAdding(true);
              setError(null);
              setNotice(null);
            }}
          >
            <Plus size={13} />
            {c.addProject}
          </Button>
        </div>
      }
    >
      <div
        className="workspace-management"
        aria-busy={disabled}
        ref={attachWorkspaceLoad}
      >
        <div className="workspace-management-intro">
          <p>{c.manageHint}</p>
        </div>
        {busy === "reload" && (
          <p role="status" className="workspace-management-message">
            <LoadingIcon size={13} />
            {c.loadingWorkspace}
          </p>
        )}
        {error && (
          <p role="alert" className="workspace-feedback">
            {failureText(error)}
          </p>
        )}
        {notice && (
          <p
            role="status"
            className="workspace-feedback workspace-feedback--success"
          >
            {t(notice)}
          </p>
        )}
        {workspace && (
          <>
            <div
              className="workspace-management-list"
              role="list"
              aria-label={c.members}
            >
              {roots.map((root) => (
                <WorkspaceProjectRow
                  key={root.id}
                  name={root.name}
                  path={
                    root.location?.kind === "wsl"
                      ? `${root.location.distribution} · ${root.path}`
                      : root.path
                  }
                  missing={root.status === "missing"}
                >
                  <span
                    className="workspace-availability"
                    data-missing={root.status === "missing" || undefined}
                  >
                    <span />
                    {t(root.status)}
                  </span>
                  {roots.length > 1 && (
                    <Tooltip
                      delay={300}
                      content={
                        <>
                          {c.remove} · {c.unlinkHint}
                        </>
                      }
                    >
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        disabled={disabled}
                        pending={busy === `remove:${root.id}`}
                        aria-label={`${c.remove}: ${root.name} (${root.path})`}
                        onClick={() => remove(root.id)}
                      >
                        <Unlink size={14} />
                      </Button>
                    </Tooltip>
                  )}
                </WorkspaceProjectRow>
              ))}
              {!roots.length && (
                <p className="workspace-management-message">{c.noRoots}</p>
              )}
            </div>
            {!adding && roots.length === 1 && (
              <button
                type="button"
                className="workspace-add-row"
                onClick={() => setAdding(true)}
                disabled={disabled}
              >
                <Plus size={16} />
                <span>{c.noReferences}</span>
              </button>
            )}
            {adding && (
              <div className="workspace-add-panel">
                <div className="workspace-section-label">
                  <span>{c.addProject}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    aria-label={c.close}
                    disabled={disabled}
                    onClick={() => {
                      setAdding(false);
                      focusAddTrigger();
                    }}
                  >
                    <X size={15} />
                  </Button>
                </div>
                <WorkspaceProjectSources
                  mode={mode}
                  onModeChange={setMode}
                  projects={projects}
                  loading={busy === "reload"}
                  error={projectsError ? failureText(projectsError) : null}
                  onRetry={() => void reload()}
                  disabled={disabled}
                  paths={roots.map((root) => root.path)}
                  path={localPath}
                  onPathChange={setLocalPath}
                  onBrowse={browse}
                  onChoose={(project) => setSelectedProject(project.id)}
                  selectedId={selectedProject}
                />
                {mode === "local" && (
                  <Field disabled={disabled}>
                    <Label>{c.projectName}</Label>
                    <Input
                      maxLength={120}
                      value={name}
                      onChange={(event) => setName(event.currentTarget.value)}
                    />
                  </Field>
                )}
                <div className="workspace-add-footer">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => {
                      setAdding(false);
                      focusAddTrigger();
                    }}
                  >
                    {c.cancel}
                  </Button>
                  <Button
                    size="sm"
                    disabled={disabled || !canAdd}
                    pending={busy === "add"}
                    onClick={add}
                  >
                    <Plus size={13} />
                    {c.confirmAdd}
                  </Button>
                </div>
              </div>
            )}
            <div className="workspace-management-footer">
              <span>{c.nextRun}</span>
              <span>{c.unlinkHint}</span>
            </div>
          </>
        )}
      </div>
      <DirectoryPickerDialog
        open={pickerOpen}
        initialPath={localPath.trim() || workspace?.roots[0]?.path}
        locationKind={primaryLocation?.kind ?? "host"}
        distribution={
          primaryLocation?.kind === "wsl"
            ? primaryLocation.distribution
            : undefined
        }
        onClose={() => setPickerOpen(false)}
        onSelect={(selection) => {
          setLocalPath(selection.path);
          setName((current) => current || selection.name);
          setNotice(null);
          setError(null);
          setPickerOpen(false);
        }}
      />
    </SettingsCard>
  );
}
