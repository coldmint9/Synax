import { useReducedMotion, type Transition } from "motion/react";
import {
  scale,
  spring,
  transition as token,
  useTempoTransition,
} from "../../../shared/design/animateMotion";


const INSTANT: Transition = { duration: 0 };










export function useFlowMotion() {
  const reduce = useReducedMotion() ?? false;
  const pop = useTempoTransition(spring.pop);
  const send = useTempoTransition(spring.slide);
  const slide = useTempoTransition(spring.slide);
  const selection = useTempoTransition(spring.selection);
  const fade = useTempoTransition(token.fade);
  const bar = useTempoTransition(spring.progress);

  return {
    reduce,
    
    pop: reduce ? INSTANT : pop,
    
    send: reduce ? INSTANT : send,
    
    slide: reduce ? INSTANT : slide,
    
    selection: reduce ? INSTANT : selection,
    
    fade: reduce ? INSTANT : fade,
    
    bar: reduce ? INSTANT : bar,
    
    press: scale.press,
  };
}


export const FLOW_ENTER = { opacity: 0, y: 10 } as const;

export const FLOW_SEND_IN = { opacity: 0, y: 6, scale: 0.96 } as const;
export const FLOW_REST = { opacity: 1, y: 0, scale: 1 } as const;
