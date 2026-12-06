import { motion } from "motion/react";
import { createContext, useContext, useId, type ReactNode } from "react";
import clsx from "clsx";
import { spring, useTempoTransition } from "../../design/animateMotion";







const HighlightScopeContext = createContext<string>("ui-item-highlight");

export function ItemHighlightScope({ children }: { children: ReactNode }) {
  const id = useId();
  return (
    <HighlightScopeContext.Provider value={`ui-item-highlight-${id}`}>
      {children}
    </HighlightScopeContext.Provider>
  );
}

export function ItemHighlight({
  active,
  className,
}: {
  active: boolean;
  className?: string;
}) {
  const layoutId = useContext(HighlightScopeContext);
  const highlight = useTempoTransition(spring.highlight);
  if (!active) return null;
  return (
    <motion.span
      aria-hidden="true"
      layoutId={layoutId}
      transition={highlight}
      className={clsx("pointer-events-none absolute inset-0 rounded-lg", className)}
    />
  );
}
