import { DialogPanel as HeadlessPanel } from "@headlessui/react";
import { motion } from "motion/react";
import {
  useCallback,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type Ref,
  type RefObject,
} from "react";
import {
  blur,
  ReducedMotionConfig,
  scale,
  spring,
  toCssTiming,
  transition as motionTransition,
  useShouldReduceMotion,
  useTempoTransition,
} from "../../design/animateMotion";

const UPRIGHT = "perspective(500px) rotateX(0deg) scale(1)";
const TIPPED = `perspective(500px) rotateX(-20deg) scale(${scale.dialog})`;




export type ModalPanelEntrance = "tip" | "fade";











export function useModalPanelMotion(
  closing = false,
  entrance: ModalPanelEntrance = "tip",
) {
  const reduce = useShouldReduceMotion();
  const tip = useTempoTransition(spring.dialog);
  const fade = useTempoTransition(motionTransition.dialogFade);
  const dismiss = useTempoTransition(motionTransition.dismiss);
  
  if (import.meta.env.MODE === "test") return { initial: false, animate: { opacity: 1 } };
  if (entrance === "fade")
    return {
      initial: { opacity: 0 },
      animate: closing
        ? { opacity: 0, transition: dismiss }
        : { opacity: 1, transition: fade },
    };
  const hidden = {
    opacity: 0,
    filter: blur.surface,
    transform: reduce ? UPRIGHT : TIPPED,
  };
  return {
    initial: hidden,
    
    animate: closing
      ? {
          ...hidden,
          transform: reduce ? UPRIGHT : [UPRIGHT, TIPPED],
          transition: dismiss,
        }
      : {
          opacity: 1,
          filter: "blur(0px)",
          transform: UPRIGHT,
          transition: { ...tip, opacity: fade },
          transitionEnd: { filter: "none", transform: "none" },
        },
  };
}





export function useModalBackdropMotion(closing: boolean) {
  const dismiss = useTempoTransition(motionTransition.dismiss);
  return {
    initial: false as const,
    
    animate: { opacity: closing ? 0 : 1, transition: dismiss },
  };
}


export function useModalDismissDuration() {
  return Math.round(
    toCssTiming(useTempoTransition(motionTransition.dismiss)).duration,
  );
}


const HeadlessMotionPanel = HeadlessPanel as unknown as ComponentType<
  ComponentProps<typeof motion.div> & {
    ref?: Ref<HTMLDivElement>;
    as?: typeof motion.div;
  }
>;





export function ModalMotionPanel({
  entrance = "tip",
  ...props
}: ComponentProps<typeof HeadlessMotionPanel> & {
  entrance?: ModalPanelEntrance;
}) {
  const motionProps = useModalPanelMotion(false, entrance);
  return (
    <ReducedMotionConfig>
      <HeadlessMotionPanel {...motionProps} {...props} as={motion.div} />
    </ReducedMotionConfig>
  );
}










const NO_ANIMATION_STATE = 0;
const readNoAnimationState = () => NO_ANIMATION_STATE;

export function useBackdropFade(ref: RefObject<HTMLElement | null>) {
  const overlay = toCssTiming(useTempoTransition(motionTransition.overlay));
  const { duration, easing } = overlay;
  const startFade = useCallback(() => {
    const element = ref.current;
    
    if (!element || typeof element.animate !== "function") return () => {};
    const computed = window.getComputedStyle(element);
    const background = computed.backgroundColor;
    const filter = computed.backdropFilter;
    const from: Keyframe = { backgroundColor: "transparent" };
    const to: Keyframe = { backgroundColor: background };
    if (filter && filter !== "none") {
      from.backdropFilter = "none";
      to.backdropFilter = filter;
    }
    const animation = element.animate([from, to], {
      duration,
      easing,
      fill: "backwards",
    });
    return () => animation.cancel();
  }, [duration, easing, ref]);
  useSyncExternalStore(startFade, readNoAnimationState, readNoAnimationState);
}
