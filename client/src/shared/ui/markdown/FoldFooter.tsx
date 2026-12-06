import { useLocale } from "../../hooks/useLocale";





export function FoldFooter({
  expanded,
  hiddenLines,
  onToggle,
  className = "md-fold-toggle",
}: {
  expanded: boolean;
  hiddenLines: number;
  onToggle: () => void;
  className?: string;
}) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      className={className}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded
        ? t("longContentShowLess")
        : t("longContentShowMore", { lines: hiddenLines })}
    </button>
  );
}
