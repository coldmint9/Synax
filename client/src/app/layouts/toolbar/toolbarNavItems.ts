import { CodeXml, type IconComponent } from "@/shared/ui/icons";
import { GitMerge } from "lucide-react";
import { t, type I18nKey, type Locale } from "../../../shared/lib/i18n";
import type { ActivityPanel } from "../ActivityBar";

export type ToolbarIcon = IconComponent;


export type ToolbarNavLabel = Readonly<Record<Locale, string>>;





function navLabel(key: I18nKey): ToolbarNavLabel {
  return Object.freeze({ zh: t("zh", key), en: t("en", key) });
}


export interface ToolbarNavItem {
  readonly id: Extract<
    ActivityPanel,
    "sessions" | "git"
  >;
  readonly label: ToolbarNavLabel;
  readonly icon: ToolbarIcon;
  




  readonly withoutWorkspace: "disabled" | "hidden" | null;
}

export const TOOLBAR_NAV_ITEMS: readonly ToolbarNavItem[] = Object.freeze([
  Object.freeze({
    id: "sessions",
    label: navLabel("panelWork"),
    icon: CodeXml,
    withoutWorkspace: "disabled",
  }),
  Object.freeze({
    id: "git",
    label: navLabel("panelGit"),
    icon: GitMerge,
    withoutWorkspace: "hidden",
  }),
]);
