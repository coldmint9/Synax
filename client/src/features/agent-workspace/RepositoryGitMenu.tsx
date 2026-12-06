import { useState } from "react";
import { CloudUpload, MoreHorizontal } from "@/shared/ui/icons";
import { ArrowDownToLine, GitCommitHorizontal } from "lucide-react";
import { Menu, MenuAction, MenuButton, MenuItems } from "../../shared/ui/ui/Menu";
import { useLocale } from "../../shared/hooks/useLocale";
import { requestGitSync } from "../git/gitSyncTarget";
import { SessionCommitDialog } from "./SessionCommitDialog";
import { SessionPushDialog } from "./SessionPushDialog";


export interface RepositoryGitCounts {
  dirty: number;
  ahead: number;
  behind: number;
}

interface Props {
  sessionId: string;
  
  projectId?: string;
  rootId?: string;
  branch: string;
  counts?: RepositoryGitCounts | null;
  disabled?: boolean;
  onChanged: () => void;
}





export function RepositoryGitMenu({
  sessionId,
  projectId,
  rootId,
  branch,
  counts,
  disabled,
  onChanged,
}: Props) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const dirty = counts?.dirty ?? 0;
  const ahead = counts?.ahead ?? 0;
  const behind = counts?.behind ?? 0;
  const [commitOpen, setCommitOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const closeCommit = () => setCommitOpen(false);
  const closePush = () => setPushOpen(false);
  return (
    <>
      <Menu>
        <MenuButton
          className="ws-branch-more"
          disabled={disabled}
          data-pending={dirty > 0 || behind > 0 || ahead > 0 ? "" : undefined}
          aria-label={zh ? "Git 操作" : "Git actions"}
          title={
            zh ? "拉取、推送与提交" : "Pull, push and commit"
          }
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </MenuButton>
        <MenuItems className="ws-branch-menu">
          <MenuAction
            onClick={() => setCommitOpen(true)}
            disabled={Boolean(disabled || !projectId)}
          >
            <GitCommitHorizontal size={14} aria-hidden="true" />
            <span>{zh ? "提交…" : "Commit…"}</span>
            {dirty > 0 && (
              <small className="ws-branch-menu-hint">
                {zh ? `${dirty} 个文件` : `${dirty} files`}
              </small>
            )}
          </MenuAction>
          <MenuAction onClick={() => setPushOpen(true)} disabled={disabled}>
            <CloudUpload size={14} aria-hidden="true" />
            <span>{zh ? "推送…" : "Push…"}</span>
            {ahead > 0 && (
              <small className="ws-branch-menu-hint">
                {zh ? `${ahead} 个提交` : `${ahead} commits`}
              </small>
            )}
          </MenuAction>
          <MenuAction
            onClick={() =>
              requestGitSync({ kind: "session", sessionId, projectId, rootId })
            }
            disabled={disabled}
          >
            <ArrowDownToLine size={14} aria-hidden="true" />
            <span>{zh ? "拉取…" : "Pull…"}</span>
            {behind > 0 && (
              <small className="ws-branch-menu-hint">
                {zh ? `${behind} 个新提交` : `${behind} new commits`}
              </small>
            )}
          </MenuAction>
        </MenuItems>
      </Menu>
      {commitOpen && projectId && (
        <SessionCommitDialog
          isOpen
          sessionId={sessionId}
          projectId={projectId}
          rootId={rootId}
          branch={branch}
          changedFiles={dirty}
          onClose={closeCommit}
          onCommitted={() => onChanged()}
        />
      )}
      {pushOpen && (
        <SessionPushDialog
          isOpen
          sessionId={sessionId}
          rootId={rootId}
          branch={branch}
          pendingCount={ahead || undefined}
          onClose={closePush}
          onPushed={() => onChanged()}
        />
      )}
    </>
  );
}
