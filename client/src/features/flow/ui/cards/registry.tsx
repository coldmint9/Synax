import { memo, type ComponentType } from "react";
import { useFlowStore } from "../../data/flow-store";
import { flowCardSummary, type FlowCard, type FlowCardKind } from "../../data/flow-types";
import { useFlowActions } from "../flow-actions";
import { ApprovalCard, ChoiceCard, PlanCard } from "./InteractionCards";
import { DigestCard, ReportCard, ResultCard, TrendCard } from "./OutcomeCards";
import { HandoffCard } from "./MemberCards";
import { ProgressCard } from "./ProgressCard";
import { TerminalCard } from "./TerminalCard";


export const FLOW_CARD_REGISTRY: { [K in FlowCardKind]: ComponentType<{ card: Extract<FlowCard, { kind: K }> }> } = {
  progress: ProgressCard,
  approval: ApprovalCard,
  choice: ChoiceCard,
  plan: PlanCard,
  result: ResultCard,
  report: ReportCard,
  trend: TrendCard,
  digest: DigestCard,
  handoff: HandoffCard,
  terminal: TerminalCard,
};

export function FlowCardView({ card }: { card: FlowCard | { kind: string; cardId?: string; data?: unknown } }) {
  const Component = (FLOW_CARD_REGISTRY as Record<string, ComponentType<{ card: FlowCard }> | undefined>)[card.kind];
  if (!Component) return <div className="txt" data-card-fallback="">{flowCardSummary(card)}</div>;
  return <Component card={card as FlowCard} />;
}





export const FlowCardSlot = memo(function FlowCardSlot({ cardId, fallback }: { cardId: string; fallback: FlowCard }) {
  const actions = useFlowActions();
  const card = useFlowStore((s) => s.channels[actions.channelId]?.cards[cardId]) ?? fallback;
  
  const superseded = useFlowStore((s) => {
    if (fallback.kind !== "progress" || card.state !== "resolved" || !card.threadId) return false;
    const cards = s.channels[actions.channelId]?.cards ?? {};
    return Object.values(cards).some((other) => other.kind === "result" && other.threadId === card.threadId);
  });
  if (superseded) return null;
  return <FlowCardView card={card} />;
});
