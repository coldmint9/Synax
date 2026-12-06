import { bindIntermittentMotion } from "../../core/intermittentMotion";
import type { ThinkingStateId } from "./marks";


function orbitFrames(dot: SVGCircleElement, state: ThinkingStateId): Keyframe[] {
  const x = Number(dot.getAttribute("cx")) - 16;
  const y = Number(dot.getAttribute("cy")) - 15.35;
  const aspect = state === "think" ? 1 : 3.35 / 9;
  return Array.from({ length: 13 }, (_, step) => {
    const angle = step * Math.PI / 6;
    const dx = x * (Math.cos(angle) - 1) - y * Math.sin(angle) / aspect;
    const dy = y * (Math.cos(angle) - 1) + x * Math.sin(angle) * aspect;
    return { transform: `translate(${dx}px, ${dy}px)` };
  });
}

export function bindChipParticleMotion(svg: SVGSVGElement, state: ThinkingStateId) {
  const dots = Array.from(svg.querySelectorAll("circle"));
  if (!dots.length || !dots[0].animate || state === "done") return;
  const pulse = state === "wait" || state === "error";
  const frames = dots.map(dot => pulse
    ? [{ transform: "none" }, { transform: "scale(1.25)", offset: 0.4 }, { transform: "none" }]
    : orbitFrames(dot, state));
  let animations: Animation[] = [];
  const cancel = () => {
    for (const animation of animations) animation.cancel();
    animations = [];
  };
  return bindIntermittentMotion(svg, () => {
    cancel();
    animations = dots.map((dot, i) => dot.animate(frames[i], {
      duration: pulse ? 260 : 480,
      delay: pulse ? i * 50 : 0,
      easing: "cubic-bezier(.42,0,.22,1)",
    }));
  }, cancel);
}
