import { useCallback, useSyncExternalStore } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import {
  InteractionCard,
  InteractionSessionProvider,
} from "./AgentInteractionPanel";
import { getConversationController } from "./state/conversationController";
import { useScopedConversationValue } from "./state/useConversationState";
import { useLocale } from "../../shared/hooks/useLocale";


const SUBSCRIPTION_SNAPSHOT = 0;
function subscriptionSnapshot(): number {
  return SUBSCRIPTION_SNAPSHOT;
}
const noopRelease = () => {};














export function SubSessionForm({
  session,
  activeRunId,
}: {
  session: AgentSession;
  
  activeRunId: string | null;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const controller = getConversationController(session.id);

  
  
  
  const syncInteractions = useCallback(() => {
    void controller.refreshInteractions();
    return noopRelease;
  }, [controller, session.updatedAt, activeRunId]);
  useSyncExternalStore(
    syncInteractions,
    subscriptionSnapshot,
    subscriptionSnapshot,
  );

  const interactions =
    useScopedConversationValue(controller, (state) => state.interactions) ?? [];
  const loading =
    useScopedConversationValue(controller, (state) => state.interactionLoading) ??
    false;
  const error = useScopedConversationValue(
    controller,
    (state) => state.interactionError,
  );
  
  
  
  const afterReply = useCallback(() => {
    void controller.refreshInteractions();
  }, [controller]);

  const pending = interactions.filter(
    (item) =>
      item.status === "pending" &&
      (!activeRunId || item.runId === activeRunId),
  );

  if (error) {
    return (
      <p className="subagent-approval-note" role="alert">
        {error}
      </p>
    );
  }
  if (!pending.length) {
    return loading ? (
      <p className="subagent-approval-note" role="status">
        {zh ? "正在读取这个子代理的待填表单…" : "Reading this subagent's parked form…"}
      </p>
    ) : null;
  }
  return (
    <div className="subagent-approval">
      <InteractionSessionProvider controller={controller} onAnswered={afterReply}>
        {pending.map((interaction) => (
          <InteractionCard key={interaction.id} interaction={interaction} />
        ))}
      </InteractionSessionProvider>
    </div>
  );
}
