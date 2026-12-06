import { useCallback, useState } from "react";
import { X } from "@/shared/ui/icons";
import { useLocale } from "../../shared/hooks/useLocale";

const key = "synax:project-import-hint-dismissed";

function readDismissed(): boolean {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

export function ProjectImportHint({
  hasProject,
  onImport,
  targetActivated = false,
}: {
  hasProject: boolean;
  onImport: () => void;
  targetActivated?: boolean;
}) {
  const { locale } = useLocale();
  const [dismissed, setDismissed] = useState(readDismissed);
  const dismiss = useCallback(() => {
    setDismissed(true);
    try {
      localStorage.setItem(key, "true");
    } catch {
    }
  }, []);
  const autoDismiss = hasProject || targetActivated;
  if (autoDismiss) {
    
    
    return (
      <span
        hidden
        aria-hidden="true"
        ref={(node) => {
          if (node && !dismissed) dismiss();
        }}
      />
    );
  }
  if (dismissed) return null;
  return (
    <aside
      className="project-import-hint"
      aria-label={locale === "zh" ? "导入项目引导" : "Import a project"}
    >
      <svg
        className="project-import-hint-arrow"
        width="112"
        height="60"
        viewBox="0 0 112 60"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M100 56C43 58 26 38 30 4M22 14L30 4L38 13"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <button
        type="button"
        className="project-import-hint-close"
        onClick={dismiss}
        aria-label={locale === "zh" ? "关闭导入提示" : "Dismiss import hint"}
      >
        <X size={13} />
      </button>
      <button
        type="button"
        className="project-import-hint-action"
        onClick={() => {
          dismiss();
          onImport();
        }}
      >
        {locale === "zh" ? "导入项目" : "Import project"}
      </button>
    </aside>
  );
}
