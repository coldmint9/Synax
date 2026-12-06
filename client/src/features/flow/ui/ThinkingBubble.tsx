import { bindThinkingBubbleMotion } from "./thinkingBubbleMotion";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useFlowStore } from "../data/flow-store";
import type { FlowWorkStage } from "../data/flow-types";
import { useFlowActions } from "./flow-actions";
import { FlowAvatar, hueStyle } from "./flow-bits";
import { pickThinkingSummary, runningThreadTitle, type FlowThinker } from "./flow-thinking";
import type { QAvatarMotionState } from "./q-avatar";


const POSES = {
  analyzing: "analyzing",
  replying: "replying",
  reading: "reading",
  editing: "editing",
  running: "running",
  searching: "searching",
  delegating: "delegating",
  checking: "checking",
  working: "working",
} as const satisfies Record<FlowWorkStage, QAvatarMotionState>;


export function ThinkingBubble({ agentId }: FlowThinker) {
  const { t } = useLocale();
  const actions = useFlowActions();
  const member = useFlowStore((s) => s.channels[actions.channelId]?.people[agentId]);
  const latest = useFlowStore((s) => s.channels[actions.channelId]?.memberWork[agentId]?.stage);
  const activity = useFlowStore((s) => s.channels[actions.channelId]?.memberWork[agentId]?.activity);
  const threadTitle = useFlowStore((s) => runningThreadTitle(s.channels[actions.channelId]?.threads, agentId));
  const name = member?.name ?? agentId;
  const pose = latest ? POSES[latest] ?? POSES.working : "thinking";
  const summary = pickThinkingSummary({ activity, threadTitle, fallback: t("flowThinking") });
  return (
    <div
      ref={bindThinkingBubbleMotion}
      className="flow-msg ag flow-think"
      style={hueStyle(member?.hue)}
      role="status"
      aria-label={`${name} ${summary}`}
    >
      <FlowAvatar member={member ?? { name: agentId, hue: 250 }} state={pose} still />
      <div className="body">
        <div className="who">
          <b>{name}</b>
        </div>
        <div className="flow-think-bubble" key={pose}>
          <span
            className="flow-think-shimmer"
            title={summary}
            aria-hidden="true"
          >
            {summary}
          </span>
        </div>
      </div>
    </div>
  );
}
