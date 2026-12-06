import { Bot, FileText, Sparkles, type IconComponent } from "@/shared/ui/icons";
import { Plug } from "lucide-react";
import type { TurnReference } from "../../adapters/transport/agentRuntime";


export const TURN_REFERENCE_KINDS = [
  "skill",
  "mcp",
  "file",
  "subagent",
] as const;

interface TurnReferencePresenter {
  Icon: IconComponent;
  zh: string;
  en: string;
}

const presenters: Record<TurnReference["kind"], TurnReferencePresenter> = {
  skill: { Icon: Sparkles, zh: "技能", en: "Skill" },
  mcp: { Icon: Plug, zh: "MCP", en: "MCP" },
  file: { Icon: FileText, zh: "文件", en: "File" },
  subagent: { Icon: Bot, zh: "子代理", en: "Subagent" },
};

export function turnReferenceIcon(kind: TurnReference["kind"]): IconComponent {
  return presenters[kind].Icon;
}

export function turnReferenceKindLabel(
  kind: TurnReference["kind"],
  zh: boolean,
): string {
  return zh ? presenters[kind].zh : presenters[kind].en;
}






export function readTurnReferences(value: unknown): TurnReference[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const references: TurnReference[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { kind, id, label } = entry as {
      kind?: unknown;
      id?: unknown;
      label?: unknown;
    };
    if (typeof id !== "string" || !id) continue;
    if (!TURN_REFERENCE_KINDS.includes(kind as TurnReference["kind"])) continue;
    const key = `${String(kind)}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push({
      kind: kind as TurnReference["kind"],
      id,
      ...(typeof label === "string" && label ? { label } : {}),
    });
  }
  return references;
}
