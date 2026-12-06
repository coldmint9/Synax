import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { Cloud } from "lucide-react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "../../shared/ui/ui/Dialog";
import { Button } from "../../shared/ui/ui/Button";
import { AppSelect } from "../../shared/ui/AppSelect";
import { useLocale } from "../../shared/hooks/useLocale";
import {
  agentRuntimeApi,
  type SessionGitBranches,
  type SessionGitRemoteRefs,
} from "../../adapters/transport/agentRuntime";


const noSnapshot = () => null;






export function BranchUpstreamDialog({
  sessionId,
  rootId,
  branch,
  onClose,
  onLinked,
}: {
  sessionId: string;
  rootId?: string;
  branch: string;
  onClose: () => void;
  onLinked: (result: SessionGitBranches) => void;
}) {
  const zh = useLocale().locale === "zh";
  const [refs, setRefs] = useState<SessionGitRemoteRefs["refs"] | null>(null);
  
  const [picked, setPicked] = useState<{
    key: string;
    name: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refsKey = `${sessionId}\u0000${rootId ?? ""}\u0000${branch}`;

  
  
  
  const subscribeRefs = useCallback(() => {
    let active = true;
    setRefs(null);
    setLoading(true);
    setError(null);
    void agentRuntimeApi
      .listSessionRemoteBranchRefs(sessionId, rootId)
      .then((data) => {
        if (active) setRefs(data.refs);
      })
      .catch((cause: unknown) => {
        if (active)
          setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sessionId, rootId, branch]);
  useSyncExternalStore(subscribeRefs, noSnapshot, noSnapshot);

  const options = useMemo(
    () => (refs ?? []).map((item) => ({ key: item.name, label: item.name })),
    [refs],
  );
  
  const defaultSelected = useMemo(() => {
    const sameName = (refs ?? []).filter((item) => item.branch === branch);
    return (
      sameName.find((item) => item.remote === "origin")?.name ??
      sameName[0]?.name ??
      null
    );
  }, [refs, branch]);
  const selected =
    picked?.key === refsKey ? picked.name : defaultSelected;

  async function link() {
    if (!selected || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      onLinked(
        await agentRuntimeApi.setSessionBranchUpstream(
          sessionId,
          branch,
          selected,
          rootId,
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onClose={onClose} dismissible={!submitting}>
      <DialogContent size="sm">
          <DialogTitle>
            {zh ? `关联 ${branch} 的远端` : `Link ${branch} to a remote`}
          </DialogTitle>
          <DialogBody>
            {loading ? (
              <p role="status" className="text-xs text-muted-foreground">
                {zh ? "正在读取远端分支…" : "Reading remote branches…"}
              </p>
            ) : refs && refs.length ? (
              <AppSelect
                label={zh ? "远端分支" : "Remote branch"}
                value={selected}
                onChange={(value) => setPicked({ key: refsKey, name: value })}
                options={options}
                placeholder={zh ? "选择远端分支" : "Select a remote branch"}
                isDisabled={submitting}
              />
            ) : (
              <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
                <Cloud size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                {zh
                  ? "这个仓库还没有远端分支，先拉取远端后再关联。"
                  : "This clone has no remote branches yet. Fetch the remote first."}
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="mt-2 text-xs leading-relaxed text-destructive [overflow-wrap:anywhere]"
              >
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button disabled={submitting} onClick={onClose}>
              {zh ? "取消" : "Cancel"}
            </Button>
            <Button
              variant="primary"
              pending={submitting}
              disabled={!selected || submitting}
              onClick={() => void link()}
            >
              {zh ? "关联" : "Link"}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
