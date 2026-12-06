import { useCallback, useState, type ReactNode } from "react";
import { observeResize } from "../../../../shared/core/dom";
import { IconDown } from "../flow-bits";
import { useT } from "./card-hooks";












export function Folded({ children, long: known }: { children: ReactNode; long?: boolean }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  
  
  const measureOverflow = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || expanded) return;
      const review = () => setOverflows(node.scrollHeight - node.clientHeight > 1);
      review();
      return observeResize(node, review);
    },
    [expanded, children],
  );

  const long = Boolean(known) || overflows;
  return (
    <>
      <div
        ref={measureOverflow}
        className={`flow-fold${long ? (expanded ? " expanded" : " folded") : ""}`}
        role={expanded ? "group" : undefined}
        aria-label={expanded ? t("flowReplyScroll") : undefined}
        tabIndex={expanded ? 0 : undefined}
      >
        {children}
      </div>
      {long && (
        <div className="flow-more">
          <button
            type="button"
            className="flow-more-btn"
            aria-expanded={expanded}
            aria-label={expanded ? t("flowCollapse") : t("flowExpand")}
            onClick={() => setExpanded((v) => !v)}
          >
            <IconDown aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
}
