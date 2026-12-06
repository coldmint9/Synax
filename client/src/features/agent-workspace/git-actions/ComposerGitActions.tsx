import {
  lazy,
  Suspense,
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { LoaderCircle } from "@/shared/ui/icons";
import { GitMerge, GitPullRequest } from "lucide-react";
import { Button } from "../../../shared/ui/ui/Button";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { useWorkspaceGit } from "../workspaceGitStore";
import {
  remotePrApi,
  type PrProvider,
} from "../../../adapters/transport/remotePr";
import { mergeRequestTerms } from "./mrTerms";
import "./gitActions.css";
const GitActionDialog = lazy(() => import("./GitActionDialog"));


export const COMPOSER_MR_ENTRY_VISIBLE: boolean = false;

const noSnapshot = () => null;

interface ComposerGitActionsProps {
  session?: AgentSession;
  projectId: string;
  
  inline?: boolean;
  



  sessionBusy?: boolean;
  ensureSession: () => Promise<AgentSession>;
  onOpenConversation: (sessionId: string) => void;
}







export default function ComposerGitActions(props: ComposerGitActionsProps) {
  if (!COMPOSER_MR_ENTRY_VISIBLE) return null;
  




  return (
    <ComposerGitActionsScope
      key={`${props.projectId}:${props.session?.id ?? ""}`}
      {...props}
    />
  );
}

function ComposerGitActionsScope({
  session,
  projectId,
  inline = false,
  sessionBusy = false,
  ensureSession,
  onOpenConversation,
}: ComposerGitActionsProps) {
  const { repositories } = useWorkspaceGit(projectId, session?.id);
  const reviewRepositories = repositories.filter(
    (repository) =>
      repository.status === "ready" &&
      (repository.unpushedCommitCount ?? 0) > 0,
  );
  const showPr = reviewRepositories.length > 0;
  const [intent, setIntent] = useState<"mr" | null>(null);
  const [provider, setProvider] = useState<PrProvider | null>(null);
  const terms = mergeRequestTerms(provider ?? undefined);
  const [owner, setOwner] = useState<AgentSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const creating = useRef<Promise<AgentSession> | null>(null);
  
  
  
  const providerSessionId = showPr ? session?.id : undefined;
  const subscribeProvider = useCallback(() => {
    if (!providerSessionId) return () => {};
    let active = true;
    void remotePrApi
      .discover(providerSessionId)
      .then((data) => {
        if (!active) return;
        const first =
          data.remotes.find(
            (remote) => remote.name === "origin" && remote.provider,
          ) ?? data.remotes.find((remote) => remote.provider);
        setProvider(first?.provider ?? null);
      })
      .catch(() => {
      });
    return () => {
      active = false;
    };
  }, [providerSessionId]);
  useSyncExternalStore(subscribeProvider, noSnapshot, noSnapshot);

  const open = async () => {
    if (loading || sessionBusy) return;
    const version = generation.current;
    setLoading(true);
    setError("");
    try {
      const next = session ?? (await (creating.current ??= ensureSession()));
      if (version !== generation.current) return;
      setOwner(next);
      setIntent("mr");
    } catch (e) {
      if (version === generation.current) {
        setError(e instanceof Error ? e.message : String(e));
        creating.current = null;
      }
    } finally {
      if (version === generation.current) setLoading(false);
    }
  };
  if (!showPr && !intent && !loading && !error) return null;
  return (
    <div
      className={
        inline ? "composer-git-actions-wrap is-inline" : "composer-git-actions-wrap"
      }
    >
      {(showPr || loading) && (
        <div
          className="composer-git-actions"
          role="group"
          aria-label="Git 操作"
        >
          {showPr && (
            <Button
              variant="ghost"
              size="sm"
              disabled={sessionBusy || loading}
              onClick={() => void open()}
              title={`${terms.full} · 合并与远程同步`}
            >
              {terms.short === "MR" ? (
                <GitMerge size={14} />
              ) : (
                <GitPullRequest size={14} />
              )}
              <span>{terms.short}</span>
            </Button>
          )}
          {loading && (
            <LoaderCircle
              size={13}
              className="git-actions-spin"
              aria-label="正在打开 Git 工作区"
            />
          )}
        </div>
      )}
      {error && (
        <p className="git-actions-error" role="alert">
          {error}
        </p>
      )}
      {intent && owner && (
        <Suspense
          fallback={
            <span role="status" className="text-xs text-muted-foreground">
              正在加载 Git 面板…
            </span>
          }
        >
          <GitActionDialog
            key={`${owner.id}:${intent}`}
            intent={intent}
            session={owner}
            onClose={() => setIntent(null)}
            onTaskReady={() => {
              setIntent(null);
              onOpenConversation(owner.id);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
