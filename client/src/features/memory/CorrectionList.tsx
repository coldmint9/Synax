import { useState } from "react";
import { Check, RefreshCw, Trash2 } from "@/shared/ui/icons";
import { ShieldOff } from "lucide-react";
import { Badge, Spinner, type Tone } from "@/shared/ui/ui/Display";
import { Button } from "@/shared/ui/ui/Button";
import { useLocale } from "../../shared/hooks/useLocale";
import type { I18nKey } from "../../shared/lib/i18n";
import type {
  CorrectionCause,
  CorrectionEnforcement,
  CorrectionSeverity,
  CorrectionStatus,
  GuardRule,
} from "../../adapters/transport/memory";
import { MemoryDeleteDialog } from "./MemoryDeleteDialog";
import { ReferenceList } from "./ReferenceList";
import { messageOf, type CorrectionRow, type CorrectionsState } from "./types";

const STATUS_LABEL: Record<CorrectionStatus, I18nKey> = {
  active: "memoryPageStatusActive",
  exception: "memoryPageStatusException",
  resolved: "memoryPageStatusResolved",
  superseded: "memoryPageStatusSuperseded",
};

const STATUS_TONE: Record<CorrectionStatus, Tone> = {
  active: "warning",
  exception: "accent",
  resolved: "success",
  superseded: "default",
};

const SEVERITY_LABEL: Record<CorrectionSeverity, I18nKey> = {
  low: "memoryPageSeverityLow",
  medium: "memoryPageSeverityMedium",
  high: "memoryPageSeverityHigh",
};

const SEVERITY_TONE: Record<CorrectionSeverity, Tone> = {
  low: "default",
  medium: "warning",
  high: "danger",
};

const ENFORCEMENT_LABEL: Record<CorrectionEnforcement, I18nKey> = {
  advise: "memoryPageEnforcementAdvise",
  require: "memoryPageEnforcementRequire",
  block: "memoryPageEnforcementBlock",
};

const CAUSE_LABEL: Record<CorrectionCause, I18nKey> = {
  user: "memoryPageCauseUser",
  review: "memoryPageCauseReview",
  test: "memoryPageCauseTest",
  runtime: "memoryPageCauseRuntime",
  policy: "memoryPageCausePolicy",
};

function ruleText(rule: GuardRule): string {
  const parts: string[] = [];
  if (rule.tool) parts.push(`tool:${rule.tool}`);
  if (rule.pathGlob) parts.push(`path:${rule.pathGlob}`);
  if (rule.commandRegex) parts.push(`cmd:${rule.commandRegex}`);
  return parts.length > 0 ? parts.join(" · ") : "?";
}

type PendingAction = "exception" | "resolve";







export function CorrectionList({
  state,
  onSettle,
  onDelete,
  onRetry,
}: {
  state: CorrectionsState;
  onSettle: (id: string, action: PendingAction) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onRetry: () => void;
}) {
  const { t } = useLocale();
  const [pending, setPending] = useState<{
    id: string;
    action: PendingAction;
  } | null>(null);
  const [deleting, setDeleting] = useState<CorrectionRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (state.status === "loading") {
    return (
      <p className="memory-note">
        <Spinner size="sm" aria-label={t("memoryPageLoading")} />
        {t("memoryPageLoading")}
      </p>
    );
  }

  if (state.status === "error") {
    return (
      <div className="memory-alert" role="alert">
        <span>
          {t("memoryPageLoadFailed")}
          {state.error ? `: ${state.error}` : ""}
        </span>
        <Button size="xs" variant="outline" onClick={onRetry}>
          <RefreshCw size={12} aria-hidden="true" />
          {t("memoryPageRetry")}
        </Button>
      </div>
    );
  }

  if (state.status === "disabled") {
    return <p className="memory-note">{t("memoryPageDisabledBody")}</p>;
  }

  const settle = async (id: string, action: PendingAction) => {
    setPending({ id, action });
    setError(null);
    try {
      await onSettle(id, action);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPending(null);
    }
  };

  if (state.rows.length === 0) {
    return <p className="memory-note">{t("memoryPageEmptyCorrections")}</p>;
  }

  return (
    <>
      {error && (
        <p className="memory-form__error" role="alert">
          {error}
        </p>
      )}
      <ul className="memory-list">
        {state.rows.map((row) => {
          const correction = row.item.correction;
          const detail = row.detail?.correction ?? null;
          const settling = pending?.id === row.item.id;
          const rules = correction.guardRules;
          return (
            <li className="memory-correction" key={row.item.id}>
              <div className="memory-entry__head">
                <h2 className="memory-entry__title">{row.item.title}</h2>
                <div className="memory-entry__badges">
                  <Badge size="sm" tone={STATUS_TONE[correction.status]}>
                    {t(STATUS_LABEL[correction.status])}
                  </Badge>
                  <Badge size="sm" tone={SEVERITY_TONE[correction.severity]}>
                    {t(SEVERITY_LABEL[correction.severity])}
                  </Badge>
                  <Badge size="sm">
                    {t("memoryPageCause")} {t(CAUSE_LABEL[correction.cause])}
                  </Badge>
                  <Badge size="sm">
                    {t("memoryPageOccurrences")} {correction.occurrences}
                  </Badge>
                </div>
              </div>

              <dl className="memory-facts">
                <div>
                  <dt>{t("memoryPageDid")}</dt>
                  <dd>{detail?.did || "—"}</dd>
                </div>
                <div>
                  <dt>{t("memoryPageExpected")}</dt>
                  <dd>{detail?.expected || "—"}</dd>
                </div>
                <div>
                  <dt>{t("memoryPageLesson")}</dt>
                  <dd>{detail?.lesson || detail?.remedy || "—"}</dd>
                </div>
                <div>
                  <dt>{t("memoryPageEnforcement")}</dt>
                  <dd>{t(ENFORCEMENT_LABEL[correction.enforcement])}</dd>
                </div>
                {detail?.violatedRule && (
                  <div>
                    <dt>{t("memoryPageViolatedRule")}</dt>
                    <dd>{detail.violatedRule}</dd>
                  </div>
                )}
                {detail?.remedy && (
                  <div>
                    <dt>{t("memoryPageRemedy")}</dt>
                    <dd>{detail.remedy}</dd>
                  </div>
                )}
              </dl>

              <section
                className="memory-correction__section"
                aria-label={t("memoryPageGuards")}
              >
                <h3>{t("memoryPageGuards")}</h3>
                {rules.length > 0 ? (
                  <ul className="memory-rules">
                    {rules.map((rule, index) => (
                      <li key={`${row.item.id}-rule-${index}`}>
                        <code>{ruleText(rule)}</code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="memory-note memory-note--inline">
                    {t("memoryPageNoGuards")}
                  </p>
                )}
              </section>

              <ReferenceList
                label={t("memoryPageEvidence")}
                emptyLabel={t("memoryPageNoEvidence")}
                references={correction.evidence ?? row.item.origin}
              />

              <div className="memory-entry__actions">
                {correction.status === "active" && (
                  <Button
                    size="xs"
                    variant="secondary"
                    pending={settling && pending?.action === "exception"}
                    disabled={settling}
                    onClick={() => void settle(row.item.id, "exception")}
                    aria-label={`${t("memoryPageMarkException")} ${row.item.title}`}
                  >
                    <ShieldOff size={12} aria-hidden="true" />
                    {t("memoryPageMarkException")}
                  </Button>
                )}
                {(correction.status === "active" ||
                  correction.status === "exception") && (
                  <Button
                    size="xs"
                    variant="secondary"
                    pending={settling && pending?.action === "resolve"}
                    disabled={settling}
                    onClick={() => void settle(row.item.id, "resolve")}
                    aria-label={`${t("memoryPageMarkResolved")} ${row.item.title}`}
                  >
                    <Check size={12} aria-hidden="true" />
                    {t("memoryPageMarkResolved")}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="danger-soft"
                  disabled={settling}
                  onClick={() => setDeleting(row)}
                  aria-label={`${t("memoryPageDelete")} ${row.item.title}`}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  {t("memoryPageDelete")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      {deleting && (
        <MemoryDeleteDialog
          open
          title={t("memoryPageDeleteTitle")}
          body={t("memoryPageDeleteBody")}
          onClose={() => setDeleting(null)}
          onConfirm={() => onDelete(deleting.item.id)}
        />
      )}
    </>
  );
}
