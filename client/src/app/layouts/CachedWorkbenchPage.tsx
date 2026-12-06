import { createContext, useContext } from "react";
import { useLocale } from "../../shared/hooks/useLocale";
import { LoadingIcon } from "../../shared/ui/ui/LoadingIcon";

const PageActivity = createContext(true);
export function useWorkbenchPageActive(): boolean { return useContext(PageActivity); }
export function PageLoading() {
  const { t } = useLocale();
  return (
    <div className="flex h-full min-h-0 items-center justify-center gap-2 text-sm text-muted-foreground" role="status" aria-busy="true">
      <LoadingIcon size={14} />
      {t("commonLoading")}
    </div>
  );
}
