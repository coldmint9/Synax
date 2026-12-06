import { useCallback, useMemo, useRef, useSyncExternalStore, type CSSProperties, type PointerEvent } from "react";
import {
  Q_AVATAR_EYE_FILL,
  Q_AVATAR_FLIP_MS,
  Q_AVATAR_REST_PITCH,
  Q_AVATAR_REST_YAW,
  Q_AVATAR_SPIN_MS,
  Q_AVATAR_VIEWBOX,
  aimQAvatar,
  applyHireGaze,
  createQAvatarBody,
  frameQAvatar,
  hashQAvatarSeed,
  isQAvatarSpinState,
  pointerToAvatarLocal,
  qAvatarFill,
  qAvatarFlipYaw,
  restHireGaze,
  restQAvatar,
  stepQAvatar,
  type QAvatarBody,
  type QAvatarFrame,
  type QAvatarMotionState,
  type QAvatarShape,
} from "./qAvatarMath";
import { listen } from "../../../../shared/core/dom";
import { subscribeQAvatarTicker } from "./qAvatarTicker";
import { subscribeQAvatarTricks } from "./qAvatarTricks";
import { subscribeQAvatarVisibility } from "./qAvatarVisibility";
import "./qAvatar.css";

export type QAvatarSize = "xs" | "sm" | "md" | "lg" | "hero";

const SIZE_PX: Record<QAvatarSize, number> = { xs: 22, sm: 28, md: 36, lg: 48, hero: 152 };

function subscribeReducedMotion(onChange: () => void) {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function hasPreviewFlag() {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("preview");
}

function usePrefersReducedMotion(override?: boolean) {
  const matches = useSyncExternalStore(
    subscribeReducedMotion,
    prefersReducedMotion,
    () => false,
  );
  return override ?? matches;
}

function setAttr(el: Element | null, name: string, value: string) {
  if (!el) return;
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function applyFrame(
  path: SVGPathElement | null,
  face: SVGGElement | null,
  eyes: Array<SVGRectElement | null>,
  frame: QAvatarFrame,
  happy: Array<SVGPathElement | null>,
) {
  setAttr(path, "d", frame.path);
  setAttr(path, "fill", frame.fill);
  setAttr(face, "transform", frame.faceTransform);
  frame.happyEyes.forEach((d, index) => setAttr(happy[index] ?? null, "d", d));
  frame.eyes.forEach((eye, index) => {
    const el = eyes[index];
    if (!el) return;
    setAttr(el, "x", String(eye.x));
    setAttr(el, "y", String(eye.y));
    setAttr(el, "width", String(eye.width));
    setAttr(el, "height", String(eye.height));
    setAttr(el, "rx", String(eye.rx));
    setAttr(el, "ry", String(eye.rx));
  });
}


export function qAvatarMotionVars(seed: string): CSSProperties {
  const hash = hashQAvatarSeed(seed);
  const breathe = -((hash % 3400) / 1000);
  const blinkDelay = -(((hash >>> 8) % 5200) / 1000);
  const blinkDur = 4.4 + ((hash >>> 4) % 24) / 10;
  const glanceDelay = -(((hash >>> 12) % 8500) / 1000);
  return {
    ["--q-breathe-delay" as string]: `${breathe.toFixed(3)}s`,
    ["--q-blink-delay" as string]: `${blinkDelay.toFixed(3)}s`,
    ["--q-blink-dur" as string]: `${blinkDur.toFixed(3)}s`,
    ["--q-glance-delay" as string]: `${glanceDelay.toFixed(3)}s`,
  };
}

export function QAvatar({
  seed,
  hue,
  color,
  shape = "cloud",
  state = "idle",
  size = "md",
  interactive = false,
  gaze = false,
  cycle = false,
  preview,
  reduceMotion,
  spin = false,
  idleTricks = true,
  className,
}: {
  seed: string;
  hue?: number | null;
  color?: string;
  shape?: QAvatarShape;
  state?: QAvatarMotionState;
  size?: QAvatarSize;
  interactive?: boolean;
  
  gaze?: boolean;
  
  cycle?: boolean;
  
  preview?: boolean;
  reduceMotion?: boolean;
  
  spin?: boolean;
  idleTricks?: boolean;
  className?: string;
}) {
  const reduced = usePrefersReducedMotion(reduceMotion);
  const freezeBlink = preview ?? hasPreviewFlag();
  const showcase = Boolean(cycle) && !reduced && !freezeBlink;
  const fill = color ?? qAvatarFill(hue);
  const bodyRef = useRef<QAvatarBody | null>(null);
  if (!bodyRef.current || bodyRef.current.seed !== seed) {
    bodyRef.current = createQAvatarBody({
      seed,
      shape,
      color: fill,
      state,
      cycle: showcase,
      preview: freezeBlink,
      reducedMotion: reduced,
    });
  } else {
    const current = bodyRef.current;
    current.shape = shape;
    current.color = fill;
    current.cycle = showcase;
    current.preview = freezeBlink;
    current.reducedMotion = reduced;
    
    if (!showcase) current.state = state;
  }
  const body = bodyRef.current;
  
  
  const stillState: QAvatarMotionState = showcase ? "idle" : state;
  const bakedFrame = useMemo(() => {
    const still = createQAvatarBody({
      seed,
      shape,
      color: fill,
      state: stillState,
      preview: true,
      reducedMotion: true,
    });
    restQAvatar(still);
    return frameQAvatar(still);
  }, [seed, shape, fill, stillState]);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const faceRef = useRef<SVGGElement | null>(null);
  const eyeRefs = useRef<Array<SVGRectElement | null>>([null, null]);
  const happyRefs = useRef<Array<SVGPathElement | null>>([null, null]);

  
  
  const visibleRef = useRef(true);
  const visibleListeners = useRef<Set<() => void>>(new Set());
  const subscribeVisible = useCallback((onChange: () => void) => {
    const listeners = visibleListeners.current;
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);
  const readVisible = useCallback(() => visibleRef.current, []);
  const visible = useSyncExternalStore(subscribeVisible, readVisible, readVisible);
  const useJsMorph = showcase && !reduced && visible;
  
  
  
  const spinning = !showcase && !reduced && !freezeBlink && visible && (spin || isQAvatarSpinState(state));
  const motion = reduced || freezeBlink ? "static" : showcase || spinning ? "js" : "css";

  
  
  
  
  const attachHost = useCallback((host: HTMLSpanElement | null) => {
    if (!host) return undefined;
    const cleanups: Array<(() => void) | undefined> = [];

    cleanups.push(
      subscribeQAvatarVisibility(host, (next) => {
        setAttr(host, "data-visible", next ? "true" : "false");
        if (visibleRef.current === next) return;
        visibleRef.current = next;
        for (const notify of visibleListeners.current) notify();
      }),
    );

    if (idleTricks && motion !== "static" && visible && !spinning) {
      cleanups.push(subscribeQAvatarTricks(host));
    }

    if (idleTricks && motion !== "static" && visible && !useJsMorph && !spinning) {
      let stopFlip: (() => void) | undefined;
      const paint = () =>
        applyFrame(pathRef.current, faceRef.current, eyeRefs.current, frameQAvatar(body), happyRefs.current);
      const restore = () => {
        body.yaw = Q_AVATAR_REST_YAW;
        body.pitch = Q_AVATAR_REST_PITCH;
        applyFrame(pathRef.current, faceRef.current, eyeRefs.current, bakedFrame, happyRefs.current);
      };
      const startFlip = (loop: boolean) => {
        stopFlip?.();
        let elapsed = 0;
        const period = loop ? 2800 : Q_AVATAR_FLIP_MS;
        stopFlip = subscribeQAvatarTicker((dt) => {
          elapsed += dt;
          const cycle = loop ? elapsed % period : elapsed;
          const t = Math.min(1, cycle / Q_AVATAR_FLIP_MS);
          if (!loop && t >= 1) {
            stopFlip?.();
            stopFlip = undefined;
            restore();
            return;
          }
          body.yaw = qAvatarFlipYaw(t);
          body.pitch = Q_AVATAR_REST_PITCH;
          paint();
        });
      };
      const sync = () => {
        const loop = host.getAttribute("data-trick-loop") === "flip";
        const once = host.getAttribute("data-trick") === "flip";
        if (loop || once) startFlip(loop);
        else {
          stopFlip?.();
          stopFlip = undefined;
          restore();
        }
      };
      const observer = new MutationObserver(sync);
      observer.observe(host, { attributes: true, attributeFilter: ["data-trick", "data-trick-loop"] });
      sync();
      cleanups.push(() => {
        observer.disconnect();
        stopFlip?.();
        body.yaw = Q_AVATAR_REST_YAW;
        body.pitch = Q_AVATAR_REST_PITCH;
      });
    }

    
    
    
    if (spinning) {
      const paint = () =>
        applyFrame(pathRef.current, faceRef.current, eyeRefs.current, frameQAvatar(body), happyRefs.current);
      body.pitch = Q_AVATAR_REST_PITCH;
      paint();
      cleanups.push(
        subscribeQAvatarTicker((dt) => {
          
          
          
          stepQAvatar(body, dt);
          if (!isQAvatarSpinState(body.state)) body.yaw += (dt * (Math.PI * 2)) / Q_AVATAR_SPIN_MS;
          paint();
        }),
      );
      cleanups.push(() => {
        body.yaw = Q_AVATAR_REST_YAW;
        body.pitch = Q_AVATAR_REST_PITCH;
      });
    } else if (useJsMorph) {
      const paint = () => {
        applyFrame(pathRef.current, faceRef.current, eyeRefs.current, frameQAvatar(body), happyRefs.current);
        setAttr(host, "data-state", body.state);
      };
      paint();
      cleanups.push(
        subscribeQAvatarTicker((dt) => {
          stepQAvatar(body, dt);
          paint();
        }),
      );
    } else {
      applyFrame(pathRef.current, faceRef.current, eyeRefs.current, bakedFrame, happyRefs.current);
      if (!showcase) setAttr(host, "data-state", state);
    }

    if (gaze && !reduced && !freezeBlink) {
      const svg = svgRef.current ?? host.querySelector<SVGSVGElement>(".q-avatar__front");
      const root = svg?.closest("[data-hire-gaze]") ?? svg?.closest(".flow-ms");
      const target: EventTarget | null = (root as EventTarget | null) ?? (typeof window === "undefined" ? null : window);
      const apply = (event: Event) => {
        const pointer = event as globalThis.PointerEvent;
        const face = svgRef.current;
        if (!face) return;
        applyHireGaze(body, pointer.clientX, pointer.clientY, face, face.getBoundingClientRect(), freezeBlink);
      };
      const leave = () => restHireGaze(body);
      const offMove = listen(target, "pointermove", apply);
      const offLeave = listen(target, "pointerleave", leave);
      cleanups.push(() => {
        offMove?.();
        offLeave?.();
        restHireGaze(body);
      });
    }

    return () => {
      for (let index = cleanups.length - 1; index >= 0; index -= 1) cleanups[index]?.();
    };
  }, [body, bakedFrame, freezeBlink, gaze, idleTricks, motion, reduced, showcase, spinning, state, useJsMorph, visible]);

  const onPointerEnter = () => {
    if (!interactive || reduced) return;
    body.hover = 1;
  };
  const onPointerLeave = () => {
    if (!interactive) return;
    body.hover = 0;
    body.press = 0;
    body.tmx = 0;
    body.tmy = 0;
  };
  const onPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    if (reduced) return;
    
    if (gaze) return;
    if (!interactive) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    body.press = 1;
    body.hover = 1;
    aimQAvatar(
      body,
      pointerToAvatarLocal(event.clientX, event.clientY, svgRef.current ?? {}),
    );
  };
  const onPointerMove = (event: PointerEvent<HTMLSpanElement>) => {
    if (!interactive || reduced || (!body.hover && !body.press)) return;
    aimQAvatar(
      body,
      pointerToAvatarLocal(event.clientX, event.clientY, svgRef.current ?? {}),
    );
  };
  const onPointerUp = () => {
    if (interactive) body.press = 0;
  };

  const px = SIZE_PX[size];
  const frame = useJsMorph ? frameQAvatar(body) : bakedFrame;
  return (
    <span
      ref={attachHost}
      className={["q-avatar", `q-avatar--${size}`, className].filter(Boolean).join(" ")}
      data-testid="q-avatar"
      data-seed={seed}
      data-state={body.state}
      data-shape={shape}
      data-motion={motion}
      data-visible={visible ? "true" : "false"}
      data-cycle={showcase ? "true" : undefined}
      data-spin={spinning ? "true" : undefined}
      data-reduced={reduced ? "true" : undefined}
      data-preview={freezeBlink ? "true" : undefined}
      style={{ width: px, height: px, ...qAvatarMotionVars(seed), ["--q-fill" as string]: fill }}
      aria-hidden="true"
      onPointerEnter={interactive ? onPointerEnter : undefined}
      onPointerLeave={interactive ? onPointerLeave : undefined}
      onPointerDown={interactive ? onPointerDown : undefined}
      onPointerMove={interactive ? onPointerMove : undefined}
      onPointerUp={interactive ? onPointerUp : undefined}
    >
      <span className="q-avatar__bounce">
        <span className="q-avatar__spin">
          <span className="q-avatar__flip">
            <svg
              ref={svgRef}
              className="q-avatar__front"
              viewBox={Q_AVATAR_VIEWBOX}
              width={px}
              height={px}
              overflow="visible"
              aria-hidden="true"
            >
              <g className="q-avatar__body">
                <path ref={pathRef} className="q-avatar__skin" d={frame.path} fill={frame.fill} />
              </g>
              <g ref={faceRef} className="q-avatar__face" transform={frame.faceTransform}>
                <g className="q-avatar__eyes">
                  {frame.eyes.map((eye, index) => (
                    <rect
                      key={index}
                      ref={(node) => {
                        eyeRefs.current[index] = node;
                      }}
                      className={["q-avatar__eye", index === 0 ? "q-avatar__eye--l" : "q-avatar__eye--r"].join(" ")}
                      x={eye.x}
                      y={eye.y}
                      width={eye.width}
                      height={eye.height}
                      rx={eye.rx}
                      ry={eye.rx}
                      fill={Q_AVATAR_EYE_FILL}
                    />
                  ))}
                </g>
                <g className="q-avatar__happy">
                  {frame.happyEyes.map((d, index) => (
                    <path
                      key={index}
                      ref={(node) => {
                        happyRefs.current[index] = node;
                      }}
                      className="q-avatar__happy-eye"
                      stroke={Q_AVATAR_EYE_FILL}
                      d={d}
                    />
                  ))}
                </g>
              </g>
            </svg>
          </span>
        </span>
      </span>
    </span>
  );
}
