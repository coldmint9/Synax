import { Search } from "@/shared/ui/icons";
import { useLocale } from "../../../shared/hooks/useLocale";
import { requestGlobalSearch } from "../../../features/global-search/globalSearchEvents";
import { ToolbarIconButton } from "./ToolbarIconButton";








export function GlobalSearchButton() {
  const { locale } = useLocale();
  return (
    <ToolbarIconButton
      icon={Search}
      label={locale === "zh" ? "搜索（⌘F）" : "Search (⌘F)"}
      className="wh-btn--search"
      onClick={requestGlobalSearch}
    />
  );
}
