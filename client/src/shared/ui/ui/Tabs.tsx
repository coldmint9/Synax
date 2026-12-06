import {
  Tab as HeadlessTab,
  TabGroup,
  TabList as HeadlessList,
  TabPanel as HeadlessPanel,
  TabPanels,
  type TabProps,
} from "@headlessui/react";
import clsx from "clsx";
import { motion } from "motion/react";
import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import {
  ReducedMotionConfig,
  spring,
  useTempoTransition,
} from "../../design/animateMotion";

export { TabGroup, TabPanels };





const SELECTION_LAYOUT_ID = "ui-tab-selection";

export function TabList({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <ReducedMotionConfig>
      <HeadlessList
        {...props}
        className={clsx("flex min-w-0 items-center gap-1", className)}
      />
    </ReducedMotionConfig>
  );
}
export const Tab = forwardRef<
  HTMLButtonElement,
  Omit<TabProps<"button">, "as" | "className" | "children"> & {
    className?: string;
    children?: ReactNode;
  }
>(function Tab({ className, children, ...props }, ref) {
  const selection = useTempoTransition(spring.selection);
  return (
    <HeadlessTab
      {...props}
      ref={ref}
      className={clsx(
        "relative inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs text-muted-foreground outline-none transition-colors data-selected:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none",
        className,
      )}
    >
      {({ selected }) => (
        <>
          {selected ? (
            <motion.span
              aria-hidden="true"
              layoutId={SELECTION_LAYOUT_ID}
              className="absolute inset-0 rounded-lg bg-card shadow-sm"
              transition={selection}
            />
          ) : null}
          <span className="relative z-10 inline-flex min-w-0 items-center gap-1.5">
            {children}
          </span>
        </>
      )}
    </HeadlessTab>
  );
});
export function TabPanel({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <HeadlessPanel
      {...props}
      className={clsx(
        "min-w-0 outline-none focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    />
  );
}
