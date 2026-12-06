import { useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, LoaderCircle, ShieldCheck, X } from "@/shared/ui/icons";
import { useLocale } from "../../../shared/hooks/useLocale";
import type { PermissionDecision } from "../../../adapters/transport/agentRuntime";
import { ActivityStatus } from "../../../shared/ui/beautiful-ui/ActivityStatus";
import { resolveApprovalAsk } from "./approvalQuestion";






export function listPendingPermissions(
  permissions: PermissionDecision[],
  activeRunId?: string | null,
): PermissionDecision[] {
  return permissions.filter(
    (p) =>
      p.action === "ask" &&
      !p.resolvedAt &&
      (activeRunId === undefined || !p.runId || p.runId === activeRunId),
  );
}

type Reply = "once" | "always" | "reject";
type ReplyHandler = (
  permissionId: string,
  reply: Reply,
) => void | Promise<void>;
interface ActionsProps {
  permissionId: string;
  onReply: ReplyHandler;
  size?: "mini" | "strip";
  allowedReplies?: unknown;
  children?: ReactNode;
}

export function AgentQuickApprovalActions({
  permissionId,
  onReply,
  size = "mini",
  allowedReplies,
  children,
}: ActionsProps) {
  const { t, locale } = useLocale();
  const [pending, setPending] = useState<Reply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const locked = useRef(false);
  const isMini = size === "mini";
  const supports = (reply: Reply) =>
    !Array.isArray(allowedReplies) || allowedReplies.includes(reply);

  async function reply(choice: Reply) {
    if (locked.current || !supports(choice)) return;
    locked.current = true;
    setPending(choice);
    setError(null);
    try {
      await onReply(permissionId, choice);
      
    } catch (err) {
      locked.current = false;
      setPending(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div
      className="bui-approval-action-area"
      onClick={(event) => event.stopPropagation()}
    >
      <div
        className="bui-approval-actions"
        data-size={size}
        aria-busy={pending !== null}
      >
        {supports("once") && (
          <button
            type="button"
            className="bui-approval-button bui-approval-button--primary"
            disabled={pending !== null}
            aria-label={t("permAllowOnce")}
            onClick={() => void reply("once")}
          >
            {pending === "once" ? (
              <LoaderCircle
                size={14}
                className="bui-status-spinner"
                aria-hidden
              />
            ) : (
              <Check size={14} aria-hidden />
            )}
            {!isMini && t("permAllowOnce")}
          </button>
        )}
        {supports("always") && (
          <button
            type="button"
            className="bui-approval-button"
            disabled={pending !== null}
            aria-label={t("permAlwaysAllow")}
            title={t("permAlwaysAllowHint")}
            onClick={() => void reply("always")}
          >
            {pending === "always" && (
              <LoaderCircle
                size={14}
                className="bui-status-spinner"
                aria-hidden
              />
            )}
            {!isMini && t("permAlwaysAllow")}
            {isMini && <ShieldCheck size={14} aria-hidden />}
          </button>
        )}
        {supports("reject") && (
          <button
            type="button"
            className="bui-approval-button bui-approval-button--reject"
            disabled={pending !== null}
            aria-label={t("permReject")}
            onClick={() => void reply("reject")}
          >
            {pending === "reject" ? (
              <LoaderCircle
                size={14}
                className="bui-status-spinner"
                aria-hidden
              />
            ) : (
              <X size={14} aria-hidden />
            )}
            {!isMini && t("permReject")}
          </button>
        )}
        {children}
      </div>
      {pending && (
        <span role="status" className="bui-approval-feedback">
          {locale === "zh" ? "正在提交决定…" : "Submitting decision…"}
        </span>
      )}
      {error && (
        <p data-error-toast="off" role="alert" className="bui-approval-error">
          {error}
        </p>
      )}
    </div>
  );
}

const ASK_KEYS = {
  delete: "agentApprovalAskDelete",
  write: "agentApprovalAskWrite",
  read: "agentApprovalAskRead",
  run: "agentApprovalAskRun",
  network: "agentApprovalAskNetwork",
  search: "agentApprovalAskSearch",
  tool: "agentApprovalAskTool",
} as const;

interface Props {
  permissions: PermissionDecision[];
  onReply: ReplyHandler;
  variant?: "mini" | "strip";
  showIndicator?: boolean;
  onLabelClick?: () => void;
  className?: string;
}

export function AgentQuickApproval({
  permissions,
  onReply,
  variant = "strip",
  showIndicator = false,
  onLabelClick,
  className = "",
}: Props) {
  const { t, locale } = useLocale();
  const zh = locale === "zh";
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const pending = listPendingPermissions(permissions);
  if (!pending.length) return null;
  const index = Math.max(
    0,
    pending.findIndex((item) => item.id === selectedId),
  );
  const permission = pending[index];
  const ask = resolveApprovalAsk(permission);
  const question = t(ASK_KEYS[ask.kind]);
  const args = permission.metadata?.args as Record<string, unknown> | undefined;
  const command = permission.metadata?.command ?? args?.command;
  const approvalPaths = Array.isArray(permission.metadata?.approvalPaths)
    ? permission.metadata.approvalPaths.filter(
        (value): value is string => typeof value === "string",
      )
    : [];
  const isMini = variant === "mini";
  const detailsOpen = detailsId === permission.id;
  const rawDetails = {
    tool: permission.metadata?.toolId,
    ...(typeof command === "string" ? { command } : {}),
    ...(Array.isArray(args?.argv) ? { argv: args.argv } : {}),
    targets: permission.patterns,
    ...(approvalPaths.length ? { resolvedTargets: approvalPaths } : {}),
    ...(args ?? {}),
  };

  return (
    <section
      className={`bui-approval ${className}`}
      data-variant={variant}
      aria-label={zh ? "操作审批" : "Operation approval"}
    >
      {!isMini && (
        <div className="bui-approval-ask">
          <span className="bui-approval-mark">
            <ShieldCheck size={15} aria-hidden />
          </span>
          <h3>{question}</h3>
          {pending.length > 1 && (
            <nav
              className="bui-approval-queue"
              aria-label={zh ? "待审批队列" : "Approval queue"}
            >
              <button
                type="button"
                aria-label={zh ? "上一项审批" : "Previous approval"}
                disabled={index === 0}
                onClick={() => setSelectedId(pending[index - 1].id)}
              >
                <ChevronLeft size={14} aria-hidden />
              </button>
              <span aria-live="polite">
                {index + 1} / {pending.length}
              </span>
              <button
                type="button"
                aria-label={zh ? "下一项审批" : "Next approval"}
                disabled={index === pending.length - 1}
                onClick={() => setSelectedId(pending[index + 1].id)}
              >
                <ChevronRight size={14} aria-hidden />
              </button>
            </nav>
          )}
        </div>
      )}
      {!isMini && ask.target && <pre className="bui-approval-target">{ask.target}</pre>}
      {isMini && showIndicator && (
        <ActivityStatus status="waiting_permission" compact />
      )}
      {isMini &&
        (onLabelClick ? (
          <button
            type="button"
            className="bui-approval-mini-target"
            onClick={onLabelClick}
          >
            {ask.target}
          </button>
        ) : (
          <pre className="bui-approval-mini-target">{ask.target}</pre>
        ))}
      {!isMini && detailsOpen && (
        <div
          className="bui-approval-raw"
          id={`approval-raw-${permission.id}`}
        >
          <span className="bui-approval-raw-label">
            {t("agentApprovalRaw")}
          </span>
          <pre>{JSON.stringify(rawDetails, null, 2)}</pre>
        </div>
      )}
      <AgentQuickApprovalActions
        key={permission.id}
        permissionId={permission.id}
        onReply={onReply}
        allowedReplies={permission.metadata?.allowedReplies}
        size={isMini ? "mini" : "strip"}
      >
        {!isMini && (
          <button
            type="button"
            className="bui-approval-details-toggle"
            aria-expanded={detailsOpen}
            aria-controls={`approval-raw-${permission.id}`}
            onClick={() => setDetailsId(detailsOpen ? null : permission.id)}
          >
            {detailsOpen
              ? t("agentApprovalDetailsHide")
              : t("agentApprovalDetails")}
            <ChevronDown size={13} aria-hidden />
          </button>
        )}
      </AgentQuickApprovalActions>
    </section>
  );
}
