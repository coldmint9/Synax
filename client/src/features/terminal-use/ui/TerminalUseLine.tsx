import { useLocale } from "../../../shared/hooks/useLocale";
import { terminalUseActions } from "../terminal-use-actions";
import {
  terminalLeaseLabel,
  terminalStateLabel,
  terminalTransportLabel,
  type TerminalUseModel,
} from "../terminal-use-model";






export function TerminalUseLine({
  model,
  expanded,
  onToggle,
}: {
  model: TerminalUseModel;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  return (
    <div className="tu-line" data-state={model.state} data-lease={model.leaseOwner}>
      <button
        type="button"
        className="tu-line-main"
        aria-expanded={expanded}
        onClick={onToggle}
        title={model.subtitle}
      >
        <span className="tu-line-prompt" aria-hidden="true">
          &gt;_
        </span>
        <span className="tu-line-title">{model.title}</span>
        <span className="tu-line-meta">
          {terminalTransportLabel(model.transport, zh)} · {terminalStateLabel(model.state, zh)}
        </span>
        <span className="tu-pill" data-lease={model.leaseOwner} aria-live="polite">
          {terminalLeaseLabel(model.leaseOwner, zh)}
        </span>
      </button>
      <button
        type="button"
        className="tu-line-open"
        onClick={() => terminalUseActions.openDrawer(model.projectId, model.terminalId)}
        title={zh ? "在终端抽屉中打开" : "Open in the terminal drawer"}
        aria-label={zh ? "打开终端抽屉" : "Open the terminal drawer"}
      >
        ↗
      </button>
    </div>
  );
}
