import "./typingDots.css";
import { MOTION_KEEP_ATTRIBUTE } from "../lib/motionPacing";





const keep = { [MOTION_KEEP_ATTRIBUTE]: "true" };





export function TypingDots({ big, className }: { big?: boolean; className?: string }) {
  return (
    <span
      className={`typing-dots${big ? " big" : ""}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    >
      <i {...keep} /><i {...keep} /><i {...keep} />
    </span>
  );
}
