import { copyTextToClipboard } from "../../adapters/electron/clipboard";
import { configApi } from "../../adapters/transport/config";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { fileMutationBlockReason, requestFileMutation } from "./fileContextMutations";
import { useNotificationStore } from "../../shared/state/notificationStore";
import { useShellStore } from "../../shared/state/shellStore";
import type { ContextMenuEntry } from "../../shared/ui/context-menu/types";
import type { useLocale } from "../../shared/hooks/useLocale";

type Translate = ReturnType<typeof useLocale>["t"];
interface RevealApi {
  revealWorkspaceFile?: (root: string, path: string) => Promise<boolean>;
  copyWorkspaceFile?: (root: string, path: string) => Promise<boolean>;
}
const desktop = () => (window as Window & { electronAPI?: RevealApi }).electronAPI;


const openerNames: Record<string, string> = {
  vscode: "VS Code",
  cursor: "Cursor",
  windsurf: "Windsurf",
  zed: "Zed",
  xcode: "Xcode",
  idea: "IntelliJ IDEA",
  webstorm: "WebStorm",
  pycharm: "PyCharm",
  sublime: "Sublime Text",
  finder: "Finder",
  terminal: "Terminal",
};

function configuredOpenerName(t: Translate): string {
  const selected = useShellStore.getState().preferences.editor;
  return selected === "system"
    ? t("contextSystemDefaultApp")
    : openerNames[selected] ?? selected;
}

export function absoluteWorkspacePath(root: string, relative: string): string {
  const separator = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${separator}${relative.replace(/[\\/]/g, separator)}`;
}

async function copy(value: string, t: Translate) {
  if (!await copyTextToClipboard(value)) throw new Error(t("contextCopyFailed"));
  useNotificationStore.getState().push({ type: "success", message: t("contextCopied"), duration: 1800 });
}

export function fileContextEntries({
  t, path, workspacePath, workspaceLocation, sessionId, projectId, rootId, onOpen, onDiff, onRevert, onRename, onAttach,
  canOpenFile = true, canRevert = false, busy = false,
}: {
  t: Translate;
  path: string;
  workspacePath?: string;
  
  workspaceLocation?: { kind: "host"; path: string } | { kind: "wsl"; distribution: string; path: string };
  sessionId?: string;
  
  projectId?: string;
  rootId?: string;
  onOpen?: () => void;
  onDiff?: () => void;
  onRevert?: () => void;
  
  onRename?: () => void;
  
  onAttach?: () => void;
  canOpenFile?: boolean;
  canRevert?: boolean;
  busy?: boolean;
}): ContextMenuEntry[] {
  const items: ContextMenuEntry[] = [];
  if (onDiff) items.push({ type: "action", id: "diff", label: t("contextOpenDiff"), run: onDiff });
  if (onOpen && canOpenFile) items.push({ type: "action", id: "open", label: t("contextOpenFile"), run: onOpen });
  if (workspacePath && canOpenFile) {
    items.push({
      type: "action",
      id: "open-configured",
      label: t("contextOpenConfigured", { app: configuredOpenerName(t) }),
      run: () => workspaceLocation
        ? configApi.openFile(absoluteWorkspacePath(workspacePath, path), undefined, workspaceLocation)
        : configApi.openFile(absoluteWorkspacePath(workspacePath, path)),
    });
  }
  if (onAttach) items.push({ type: "action", id: "attach", label: t("contextAttachToSession"), run: onAttach });
  if (items.length) items.push({ type: "separator" });
  items.push({ type: "action", id: "copy-relative", label: t("contextCopyRelativePath"), run: () => copy(path, t) });
  if (workspacePath) items.push({ type: "action", id: "copy-absolute", label: t("contextCopyAbsolutePath"), run: () => copy(absoluteWorkspacePath(workspacePath, path), t) });
  if (workspacePath && canOpenFile && desktop()?.revealWorkspaceFile) {
    items.push({ type: "action", id: "reveal", label: t("contextRevealFile"), run: async () => {
      const ok = await desktop()!.revealWorkspaceFile!(workspacePath, path);
      if (!ok) throw new Error(t("contextRevealFailed"));
    } });
  }
  if (workspacePath && canOpenFile) {
    if (sessionId) {
      items.push({ type: "action", id: "open-terminal", label: t("contextOpenTerminal"), run: async () => { await agentRuntimeApi.openSessionFileInSystemTerminal(sessionId, { path, rootId }); } });
    }
    if (desktop()?.copyWorkspaceFile) {
      items.push({ type: "action", id: "copy-file", label: t("contextCopyFile"), run: async () => {
        const ok = await desktop()!.copyWorkspaceFile!(workspacePath, path);
        if (!ok) throw new Error(t("contextCopyFailed"));
        useNotificationStore.getState().push({ type: "success", message: t("contextCopied"), duration: 1800 });
      } });
    }
    if (sessionId || projectId) {
      const reason = fileMutationBlockReason(sessionId, rootId, path, projectId);
      const explanation = reason === "running" ? t("contextFileRunning") : reason === "unsaved" ? t("contextFileUnsaved") : null;
      const rename = onRename ?? (() => requestFileMutation({ sessionId, projectId, rootId, path, kind: "rename" }));
      items.push({ type: "separator" },
        { type: "action", id: "rename", label: explanation ? `${t("contextRenameFile")} · ${explanation}` : t("contextRenameFile"), disabled: Boolean(reason), restoreFocus: false, run: rename },
        { type: "action", id: "trash", label: explanation ? `${t("contextTrashFile")} · ${explanation}` : t("contextTrashFile"), disabled: Boolean(reason), danger: true, restoreFocus: false, run: () => requestFileMutation({ sessionId, projectId, rootId, path, kind: "trash" }) },
      );
    }
  }
  if (canRevert && onRevert) items.push({ type: "separator" }, {
    type: "action", id: "revert", label: t("workspaceRevertFile"), danger: true, disabled: busy, restoreFocus: false, run: onRevert,
  });
  return items;
}
