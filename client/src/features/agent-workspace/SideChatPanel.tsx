import { useCallback, useRef, useState } from "react";
import { MessageCircle, PanelRightClose, RefreshCw, Trash2, X } from "@/shared/ui/icons";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import {
  clearRuntimeResourcePendingRemoval,
  markRuntimeResourcePendingRemoval,
  markRuntimeResourcesRemoved,
} from "../../shared/lib/runtimeResourceRegistry";
import { Button } from "../../shared/ui/ui/Button";
import { AlertDialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../shared/ui/ui/Dialog";
import { SideChatConversation } from "./SideChatConversation";

interface Props {
  parentSession: AgentSession;
  
  sideChatId?: string | null;
  
  onCollapse: () => void;
  onSessionReady: (sessionId: string) => void;
  
  onSessionMissing: () => void;
  
  onDeleted: () => void;
}

function isMissingSideChat(error: unknown): boolean {
  return (error as { statusCode?: number } | null)?.statusCode === 404;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function SideChatPanel({
  parentSession,
  sideChatId,
  onCollapse,
  onSessionReady,
  onSessionMissing,
  onDeleted,
}: Props) {
  const { t } = useLocale();
  const [session, setSession] = useState<AgentSession | undefined>();
  const [preparing, setPreparing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  const adoptionRef = useRef<{
    sideChatId: string;
    request: ReturnType<typeof agentRuntimeApi.getSessionSummary>;
  } | null>(null);
  const creationRef = useRef<{
    sourceId: string;
    promise: ReturnType<typeof agentRuntimeApi.createSideChat>;
  } | null>(null);

  
  
  
  const attachSection = useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const attachClose = useCallback((node: HTMLButtonElement | null) => {
    node?.focus({ preventScroll: true });
  }, []);

  
  
  const attachAdoption = useCallback(
    (node: HTMLElement | null) => {
      if (!node || !sideChatId || session?.id === sideChatId) return undefined;
      if (adoptionRef.current?.sideChatId !== sideChatId) {
        adoptionRef.current = {
          sideChatId,
          
          request: agentRuntimeApi.getSessionSummary(sideChatId, {
            silent: true,
          }),
        };
        setSession(undefined);
        setPreparing(true);
        setError(null);
      }
      const adoption = adoptionRef.current;
      if (!adoption) return undefined;
      let active = true;
      void adoption.request
        .then(({ session: stored }) => {
          if (!active) return;
          setSession(stored);
          setPreparing(false);
        })
        .catch((reason) => {
          if (!active) return;
          if (isMissingSideChat(reason)) {
            adoptionRef.current = null;
            onSessionMissing();
            return;
          }
          setError(messageOf(reason));
          setPreparing(false);
        });
      return () => {
        active = false;
      };
    },
    [attempt, onSessionMissing, session?.id, sideChatId],
  );

  
  
  const attachCreation = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || sideChatId || session || !parentSession.id) return undefined;
      setPreparing(true);
      setError(null);
      if (creationRef.current?.sourceId !== parentSession.id) {
        creationRef.current = {
          sourceId: parentSession.id,
          promise: agentRuntimeApi.createSideChat(parentSession.id),
        };
      }
      const creation = creationRef.current;
      if (!creation) return undefined;
      let active = true;
      void creation.promise
        .then(({ session: created }) => {
          if (!active) return;
          setSession(created);
          setPreparing(false);
          onSessionReady(created.id);
        })
        .catch((reason) => {
          if (!active) return;
          setError(messageOf(reason));
          setPreparing(false);
        });
      return () => {
        active = false;
      };
    },
    [attempt, onSessionReady, parentSession.id, session, sideChatId],
  );

  
  const discard = async () => {
    if (deleting || !session) return;
    setDeleting(true);
    setDeleteError(null);
    
    markRuntimeResourcePendingRemoval(session.id);
    try {
      const deleted = await agentRuntimeApi.deleteSideChat(parentSession.id);
      markRuntimeResourcesRemoved([session.id, ...deleted.deletedSessionIds]);
      if (!mountedRef.current) return;
      creationRef.current = null;
      adoptionRef.current = null;
      setSession(undefined);
      setConfirming(false);
      setDeleting(false);
      onDeleted();
    } catch (reason) {
      clearRuntimeResourcePendingRemoval(session.id);
      if (!mountedRef.current) return;
      setDeleteError(messageOf(reason));
      setDeleting(false);
    }
  };

  return (
    <>
      <section
        ref={attachSection}
        className="side-chat"
        aria-label={t("sideChatTitle")}
      >
        <header ref={attachAdoption} className="side-chat-header">
          <span className="side-chat-header-icon" aria-hidden="true">
            <MessageCircle size={13} />
          </span>
          <div className="min-w-0 flex-1">
            <strong className="block truncate text-xs">{t("sideChatTitle")}</strong>
          </div>
          {session ? (
            <button
              ref={deleteRef}
              type="button"
              className="side-chat-delete"
              aria-label={t("sideChatDelete")}
              title={t("sideChatDelete")}
              onClick={() => {
                setDeleteError(null);
                setConfirming(true);
              }}
            >
              <Trash2 size={14} />
            </button>
          ) : null}
          <button
            ref={attachClose}
            type="button"
            className="side-chat-close"
            aria-label={t("sideChatCollapse")}
            title={t("sideChatCollapse")}
            onClick={onCollapse}
          >
            <PanelRightClose size={14} />
          </button>
        </header>

        {session ? (
          <SideChatConversation key={session.id} session={session} />
        ) : (
          <div ref={attachCreation} className="side-chat-body">
            {preparing ? (
              <div className="side-chat-empty" role="status" aria-live="polite">
                <span className="side-chat-empty-icon" aria-hidden="true">
                  <RefreshCw size={17} className="animate-spin" />
                </span>
                <strong>{t("sideChatPreparing")}</strong>
              </div>
            ) : error ? (
              <div className="side-chat-empty" role="alert">
                <span
                  className="side-chat-empty-icon side-chat-empty-icon--error"
                  aria-hidden="true"
                >
                  <X size={17} />
                </span>
                <strong>{t("sideChatError")}</strong>
                <p>{error}</p>
                <button
                  type="button"
                  className="rounded-md px-3 py-1.5 text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  onClick={() => {
                    creationRef.current = null;
                    adoptionRef.current = null;
                    setAttempt((value) => value + 1);
                  }}
                >
                  {t("planRetry")}
                </button>
              </div>
            ) : (
              <div className="side-chat-empty">
                <span className="side-chat-empty-icon" aria-hidden="true">
                  <MessageCircle size={17} />
                </span>
                <strong>{t("sideChatEmptyTitle")}</strong>
                <p>{t("sideChatEmptyDescription")}</p>
              </div>
            )}
          </div>
        )}
      </section>

      {confirming ? (
        <AlertDialog
          open
          dismissible={!deleting}
          onClose={() => {
            if (deleting) return;
            setConfirming(false);
            deleteRef.current?.focus({ preventScroll: true });
          }}
        >
          <DialogContent size="sm">
              <div className="flex flex-col gap-4">
                <DialogHeader>
                  <DialogTitle>{t("sideChatDelete")}</DialogTitle>
                </DialogHeader>
                <DialogBody className="space-y-3 text-sm">
                  <DialogDescription>{t("sideChatDeleteDescription")}</DialogDescription>
                  {deleteError ? (
                    <p role="alert" data-error-toast="off" className="break-words text-danger">
                      {t("sideChatDeleteFailed")}：{deleteError}
                    </p>
                  ) : null}
                </DialogBody>
                <DialogFooter>
                  <Button
                    variant="ghost"
                    disabled={deleting}
                    autoFocus
                    onClick={() => {
                      setConfirming(false);
                      deleteRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    {t("commonCancel")}
                  </Button>
                  <Button
                    variant="danger"
                    pending={deleting}
                    disabled={deleting}
                    onClick={() => void discard()}
                  >
                    {t("sideChatDelete")}
                  </Button>
                </DialogFooter>
              </div>
          </DialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}
