import { Link } from "react-router-dom";
import type { GitLinkedSession } from "../../../../services/local-node/modules/git-epic-contracts";
import {
  Dialog,
  DialogBody,
  DialogFooter,
  DialogPanel,
  DialogTitle,
} from "../../shared/ui/ui/Dialog";
import { Button } from "../../shared/ui/ui/Button";
import { sessionPath } from "../agent-workspace/sessionRoutes";


export function GitCommitSessionsDialog({
  projectId,
  commitId,
  sessions,
  onClose,
}: {
  projectId: string;
  commitId: string;
  sessions: GitLinkedSession[];
  onClose: () => void;
}) {
  return (
    <Dialog open onClose={onClose}>
      <DialogPanel className="max-w-xl">
        <DialogTitle>{commitId.slice(0, 7)} · 提交包含的会话变更</DialogTitle>
        <DialogBody>
          {sessions.length ? (
            <ul className="git-linked-sessions">
              {sessions.map((session) => (
                <li key={session.id}>
                  <Link to={sessionPath(projectId, session.id)}>
                    {session.title || session.id}
                  </Link>
                  <span>{session.status}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p>这个提交没有可归因到会话的变更。</p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>关闭</Button>
        </DialogFooter>
      </DialogPanel>
    </Dialog>
  );
}
