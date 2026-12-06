import { useMemo, useState } from "react";
import { FoldFooter } from "./FoldFooter";
import { foldCode, type FoldLimits } from "./foldLongContent";









export function FoldedCodeBlock({
  code,
  limits,
}: {
  code: string;
  limits?: FoldLimits;
}) {
  const fold = useMemo(() => foldCode(code, limits), [code, limits]);
  const [expanded, setExpanded] = useState(false);
  if (!fold.folded) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }
  return (
    <>
      <pre>
        <code>{expanded ? code : fold.head}</code>
      </pre>
      <FoldFooter
        expanded={expanded}
        hiddenLines={fold.hiddenLines}
        onToggle={() => setExpanded((previous) => !previous)}
        className="md-fold-toggle md-fold-toggle--code"
      />
    </>
  );
}
