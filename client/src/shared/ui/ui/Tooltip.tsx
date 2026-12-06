import { Portal } from "@headlessui/react";
import {
  autoUpdate,
  flip,
  offset,
  shift,
  useDismiss,
  useClick,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useMergeRefs,
  useRole,
  type Placement,
} from "@floating-ui/react";
import { AnimatePresence, motion } from "motion/react";
import {
  cloneElement,
  useCallback,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefAttributes,
} from "react";
import { usePositionedVisibility } from "./anchoredMotion";
import {
  ReducedMotionConfig,
  scale,
  spring,
  useShouldReduceMotion,
  useTempoTransition,
} from "../../design/animateMotion";
import "./Tooltip.css";

export interface TooltipProps {
  content: ReactNode;
  children: ReactElement<
    HTMLAttributes<HTMLElement> & RefAttributes<HTMLElement>
  >;
  delay?: number;
  placement?: Placement;
  openOnFocus?: boolean;
  openOnClick?: boolean;
}


let openTooltips = 0;


function originFor(placement: Placement): string {
  const side = placement.split("-")[0];
  if (side === "top") return "bottom center";
  if (side === "bottom") return "top center";
  if (side === "left") return "right center";
  return "left center";
}







export function Tooltip({
  children,
  content,
  delay = 350,
  placement = "top",
  openOnFocus = true,
  openOnClick = false,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  
  const [warm, setWarm] = useState(false);
  






  const [positioned, setPositioned] = useState(false);
  
  const openRef = useRef(false);
  const { refs, x, y, isPositioned, context } = useFloating({
    open,
    onOpenChange: (next) => {
      if (next !== openRef.current) {
        openRef.current = next;
        
        if (next) {
          openTooltips += 1;
          setWarm(openTooltips > 1);
        } else {
          openTooltips = Math.max(0, openTooltips - 1);
        }
      }
      setOpen(next);
    },
    placement,
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  const hover = useHover(context, {
    move: false,
    mouseOnly: true,
    delay: { open: delay, close: 80 },
  });
  const focus = useFocus(context, { enabled: openOnFocus });
  const click = useClick(context, { enabled: openOnClick, toggle: false });
  const dismiss = useDismiss(context, { escapeKey: true, referencePress: !openOnClick });
  const role = useRole(context, { role: "tooltip" });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    hover,
    focus,
    click,
    dismiss,
    role,
  ]);
  const ref = useMergeRefs([refs.setReference, children.props.ref]);
  const reduce = useShouldReduceMotion();
  const enter = useTempoTransition(spring.pop);

  
  
  if (isPositioned && !positioned) setPositioned(true);

  



  const { setFloating } = refs;
  const floatingRef = useCallback(
    (node: HTMLDivElement | null) => {
      setFloating(node);
      if (!node) return undefined;
      return () => {
        setFloating(null);
        if (!openRef.current) return;
        openRef.current = false;
        openTooltips = Math.max(0, openTooltips - 1);
      };
    },
    [setFloating],
  );

  const visible = usePositionedVisibility(positioned, open);
  const hidden = { opacity: 0, scale: reduce ? 1 : scale.tooltip };
  const origin = originFor(context.placement ?? placement);

  return (
    <>
      {cloneElement(children, { ...getReferenceProps(children.props), ref })}
      <Portal>
        <AnimatePresence onExitComplete={() => setPositioned(false)}>
          {open && content ? (
            <ReducedMotionConfig>
              <motion.div
                ref={floatingRef}
                initial={warm ? false : hidden}
                animate={
                  positioned
                    ? { opacity: 1, scale: 1, transition: enter }
                    : hidden
                }
                exit={{ ...hidden, transition: warm ? { duration: 0 } : enter }}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  translate: `${x}px ${y}px`,
                  transformOrigin: origin,
                  
                  visibility: visible ? undefined : "hidden",
                }}
                {...getFloatingProps()}
                className="ui-tooltip"
              >
                {content}
              </motion.div>
            </ReducedMotionConfig>
          ) : null}
        </AnimatePresence>
      </Portal>
    </>
  );
}
