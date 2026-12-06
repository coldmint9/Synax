import { bindIntermittentMotion } from "../../../shared/core/intermittentMotion";


const gather = "cubic-bezier(.45,0,.64,1)";
const springOut = "cubic-bezier(.16,.76,.28,1)";
const settle = "cubic-bezier(.35,0,.23,1)";
const fall = "cubic-bezier(.45,0,.84,.48)";

function glance(avatar: HTMLElement, eyes: SVGGElement | null, side: number): Animation[] {
  const body = avatar.animate([
    { transform: "none", easing: gather },
    { transform: `rotate(${-2 * side}deg) scale(1.025,.975)`, offset: .18, easing: springOut },
    { transform: `translateX(${1.4 * side}px) rotate(${12 * side}deg)`, offset: .48 },
    { transform: `translateX(${1.4 * side}px) rotate(${12 * side}deg)`, offset: .56, easing: settle },
    { transform: `rotate(${-1.8 * side}deg)`, offset: .83, easing: settle },
    { transform: "none" },
  ], { duration: 690, delay: 65 });
  if (!eyes) return [body];
  const gaze = eyes.animate([
    { transform: "none", easing: settle },
    { transform: `translateX(${side * 1.8}px)`, offset: .22 },
    { transform: `translateX(${side * 1.8}px)`, offset: .52, easing: settle },
    { transform: "none" },
  ], { duration: 640 });
  return [body, gaze];
}

function blink(eyes: SVGGElement): Animation {
  return eyes.animate([
    { transform: "scale(1,1)", easing: "cubic-bezier(.48,0,.78,.42)" },
    { transform: "scale(1.04,.12)", offset: .32 },
    { transform: "scale(1.04,.12)", offset: .39, easing: springOut },
    { transform: "scale(.99,1.035)", offset: .78, easing: settle },
    { transform: "scale(1,1)" },
  ], { duration: 245 });
}

function hop(avatar: HTMLElement, side: number): Animation {
  return avatar.animate([
    { transform: "none", easing: gather },
    { transform: "translateY(1px) scale(1.10,.86)", offset: .24, easing: springOut },
    { transform: `translateY(-6px) rotate(${side * 5}deg) scale(.97,1.04)`, offset: .50, easing: fall },
    { transform: "translateY(0) scale(1,1)", offset: .67, easing: springOut },
    { transform: "translateY(1px) scale(1.07,.91)", offset: .74, easing: settle },
    { transform: "translateY(-.6px) scale(.99,1.015)", offset: .88, easing: settle },
    { transform: "none" },
  ], { duration: 620 });
}

export function bindThinkingBubbleMotion(row: HTMLDivElement | null) {
  if (!row) return;
  const avatar = row.querySelector<HTMLElement>(".q-avatar");
  if (!avatar?.animate) return;
  const eyes = avatar.querySelector<SVGGElement>(".q-avatar__eyes");
  let animations: Animation[] = [];
  let gesture = 0;
  const stop = () => {
    for (const animation of animations) animation.cancel();
    animations = [];
  };
  const play = () => {
    stop();
    const beat = gesture % 3;
    const direction = avatar.dataset.state === "reading" || avatar.dataset.state === "searching" ? -1 : 1;
    const side = Math.floor(gesture / 3) % 2 === 0 ? direction : -direction;
    gesture++;
    if (beat === 1 && eyes) animations = [blink(eyes)];
    else if (beat === 2) animations = [hop(avatar, side)];
    else animations = glance(avatar, eyes, side);
  };
  return bindIntermittentMotion(row, play, stop);
}
