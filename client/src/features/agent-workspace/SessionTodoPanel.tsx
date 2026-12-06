import { Check } from "@/shared/ui/icons";
import { Circle, ListTodo } from "lucide-react";
import type { TodoItem } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { WorkspaceSection } from "./WorkspaceSection";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { AnimatePresence, motion } from "motion/react";
import { ReducedMotionConfig, spring, transition as motionTransition, useTempoTransition } from "../../shared/design/animateMotion";

export function SessionTodoPanel({ items }: { items: TodoItem[] }) {
  const { locale } = useLocale();
  if (!items.length) return null;
  const done = items.filter((item) => item.status === "done").length;
  const zh = locale === "zh";
  const move = useTempoTransition(spring.reflow);
  const fade = useTempoTransition(motionTransition.fade);
  return (
    <WorkspaceSection
      icon={<ListTodo size={13} />}
      title={zh ? "任务进度" : "Progress"}
      summary={`${done} / ${items.length}`}
    >
      <ReducedMotionConfig>
      <ol className="work-todos">
        <AnimatePresence initial={false} mode="popLayout">
        {items.map((item) => (
          <motion.li
            key={item.id}
            data-status={item.status}
            layout="position"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0, transition: { ...move, opacity: fade } }}
            exit={{ opacity: 0, scale: 0.96, transition: fade }}
            transition={move}
          >
            {item.status === "done" ? (
              <Check size={12} aria-label={zh ? "已完成" : "Completed"} />
            ) : item.status === "in_progress" ? (
              <LoadingIcon size={12} aria-label={zh ? "进行中" : "In progress"} />
            ) : (
              <Circle size={12} aria-label={zh ? "待处理" : "Pending"} />
            )}
            <span>{item.label}</span>
          </motion.li>
        ))}
        </AnimatePresence>
      </ol>
      </ReducedMotionConfig>
    </WorkspaceSection>
  );
}
