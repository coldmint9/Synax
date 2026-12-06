import { ArrowLeft } from "@/shared/ui/icons";
import { useLocation, useNavigate } from "react-router-dom";
import { useLocale } from "../../../shared/hooks/useLocale";
import { resolveSessionsEntryPath } from "../../agent-workspace/sessionLastVisit";

type SettingsLocationState = { returnTo?: unknown } | null;





export function settingsBackTarget(
  returnTo: unknown,
  projectId: string | null,
): string {
  if (
    typeof returnTo === "string" &&
    returnTo.startsWith("/") &&
    !returnTo.startsWith("//") &&
    returnTo !== "/settings" &&
    !returnTo.startsWith("/settings?") &&
    !returnTo.startsWith("/settings/")
  ) {
    return returnTo;
  }
  return projectId ? resolveSessionsEntryPath(projectId) : "/";
}

export function SettingsBackButton({
  projectId = null,
}: {
  projectId?: string | null;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { locale } = useLocale();
  const zh = locale === "zh";
  const target = settingsBackTarget(
    (location.state as SettingsLocationState)?.returnTo,
    projectId,
  );
  return (
    <button
      type="button"
      className="extension-nav-back"
      aria-label={zh ? "返回上级" : "Back to previous page"}
      onClick={() => navigate(target)}
    >
      <ArrowLeft size={14} aria-hidden="true" />
      <span>{zh ? "返回" : "Back"}</span>
    </button>
  );
}
