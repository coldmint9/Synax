import { useCallback, useRef, useState } from "react";
import { listen, observeResize } from "../../../shared/core/dom";
import { subscribeFrame } from "../../../shared/core/frameTicker";
import { useShouldReduceMotion } from "../../../shared/design/animateMotion";
import type { ReasoningEffort } from "../../../adapters/transport/agentRuntime";
import { ALL_REASONING_EFFORTS, REASONING_EFFORT_LABELS } from "../../settings/lib/providerPresets";

const PROFILES = {
  none: { glyphs: ".", speed: 1, density: .12, glow: 0, count: 1, travel: 8 },
  low: { glyphs: ".:,;", speed: 2, density: .32, glow: .12, count: 3, travel: 16 },
  medium: { glyphs: ".:;+=", speed: 4, density: .48, glow: .24, count: 5, travel: 24 },
  high: { glyphs: ":+=x*#", speed: 7, density: .65, glow: .42, count: 8, travel: 36 },
  xhigh: { glyphs: "+x*#%@", speed: 11, density: .82, glow: .64, count: 12, travel: 48 },
  max: { glyphs: ":+=x*#%@", speed: 17, density: .95, glow: .92, count: 16, travel: 64 },
} satisfies Record<ReasoningEffort, object>;

interface Props {
  effort: ReasoningEffort;
  levels: ReasoningEffort[];
  label: string;
  disabled?: boolean;
  onChange: (effort: ReasoningEffort) => void;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
}

export function ComposerEffortControl({ effort, levels, label, disabled, onChange }: Props) {
  const reduced = useShouldReduceMotion();
  const [dragging, setDragging] = useState(false);
  const railRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const entryRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLSpanElement>(null);
  
  const animationInputsRef = useRef({ effort, reduced, disabled });
  const impactRef = useRef(0);
  const emittedImpactRef = useRef(0);
  
  const animationCleanup = useRef<(() => void) | null>(null);
  const index = Math.max(0, levels.indexOf(effort));
  const ratio = levels.length <= 1 ? .5 : index / (levels.length - 1);
  const mode = reduced || disabled ? "idle" : effort === "max" ? "loop" : dragging ? "drag" : "idle";

  const endDrag = useCallback(() => setDragging(false), []);

  




  const attachRail = useCallback(
    (node: HTMLDivElement | null) => {
      railRef.current = node;
      if (!node) return undefined;
      const stopUp = listen(window, "pointerup", endDrag);
      const stopCancel = listen(window, "pointercancel", endDrag);
      const stopBlur = listen(window, "blur", endDrag);
      return () => {
        stopUp?.();
        stopCancel?.();
        stopBlur?.();
        animationCleanup.current?.();
        animationCleanup.current = null;
        railRef.current = null;
      };
    },
    [endDrag],
  );

  




  const animateChange = (node: HTMLDivElement | null) => {
    if (!node) return;
    const before = animationInputsRef.current;
    if (
      before.effort === effort &&
      before.reduced === reduced &&
      before.disabled === disabled
    )
      return;
    animationInputsRef.current = { effort, reduced, disabled };
    const previous = before.effort;
    
    
    animationCleanup.current?.();
    animationCleanup.current = null;
    const entry = entryRef.current;
    const title = titleRef.current;
    const rail = railRef.current;
    const ring = ringRef.current;
    if (previous === effort || reduced || disabled || !entry || !title || !rail || !ring) return;
    const animations: Animation[] = [];
    let outgoing: HTMLElement | null = null;
    if (entry.animate) {
      outgoing = entry.cloneNode(true) as HTMLElement;
      outgoing.classList.add("composer-effort-title-ghost");
      outgoing.classList.toggle("is-max", previous === "max");
      outgoing.querySelector<HTMLElement>(".composer-effort-title-text")!.textContent = previous;
      title.appendChild(outgoing);
      const direction = Math.sign(ALL_REASONING_EFFORTS.indexOf(effort) - ALL_REASONING_EFFORTS.indexOf(previous));
      const options = { duration: 280, easing: "cubic-bezier(.22,.7,.22,1)" };
      const exit = outgoing.animate([
        { transform: "translateX(0)", opacity: 1 },
        { transform: `translateX(${-direction * 48}px)`, opacity: 0 },
      ], options);
      animations.push(exit, entry.animate([
        { transform: `translateX(${direction * 48}px)`, opacity: 0 },
        { transform: "translateX(0)", opacity: 1 },
      ], options));
      const ghost = outgoing;
      exit.finished.then(() => ghost.remove(), () => ghost.remove());
    }
    if (effort === "max") {
      impactRef.current = performance.now();
      if (ring.animate) {
        animations.push(ring.animate([
          { transform: "scale(.8)", opacity: .9 },
          { transform: "scale(3.2)", opacity: 0 },
        ], { duration: 650, easing: "cubic-bezier(.15,.6,.25,1)" }));
        animations.push(rail.animate([
          { boxShadow: "0 0 0 0 transparent" },
          { boxShadow: "0 0 22px 3px color-mix(in srgb, var(--accent) 40%, transparent)", offset: .18 },
          { boxShadow: "0 0 0 0 transparent" },
        ], { duration: 700, easing: "ease-out" }));
      }
    }
    animationCleanup.current = () => {
      animations.forEach(animation => animation.cancel());
      outgoing?.remove();
    };
  };

  
  
  const attachCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    const rail = canvas?.parentElement;
    const context = canvas?.getContext("2d");
    if (!canvas || !rail || !context) return undefined;
    const profile = PROFILES[effort];
    const glowCanvas = document.createElement("canvas");
    const glowContext = glowCanvas.getContext("2d");
    
    
    
    const canBlurSilhouette = (() => {
      
      
      if (!glowContext || !("filter" in glowContext)) return false;
      try {
        glowContext.filter = "blur(1px)";
        return glowContext.filter === "blur(1px)";
      } catch {
        return false;
      }
    })();
    let width = 214;
    let height = 56;
    let pixelRatio = 1;
    let color = "";
    let lastPaint = -Infinity;
    let lastBurst = -Infinity;
    let particles: Particle[] = [];
    const active = mode !== "idle";

    function layout() {
      const columns = Math.max(9, Math.min(33, Math.floor((width - 24) / 8)));
      return { columns, step: (width - 24) / columns };
    }
    function signalAt(col: number, row: number, phase: number) {
      return (Math.sin(col * .62 - phase + row * 1.7) + Math.cos(col * .29 + phase * .7 - row * 2.1) + 2) / 4;
    }
    function glyphAt(signal: number) {
      const dense = signal > 1 - profile.density;
      return dense ? profile.glyphs[Math.min(profile.glyphs.length - 1, Math.floor(signal * profile.glyphs.length))] : ".";
    }
    
    
    
    
    const GLOW_PHASES = 6;
    let glowPhase = -1;

    function buildGlow(phase: number) {
      if (!glowContext) return;
      
      
      const pixelWidth = Math.round(width * pixelRatio);
      const pixelHeight = Math.round(height * pixelRatio);
      if (glowCanvas.width !== pixelWidth || glowCanvas.height !== pixelHeight) {
        glowCanvas.width = pixelWidth;
        glowCanvas.height = pixelHeight;
      }
      glowContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      glowContext.clearRect(0, 0, width, height);
      if (!color || !canBlurSilhouette) return;
      const { columns, step } = layout();
      const lit = Math.round((columns - 1) * ratio);
      glowContext.font = "500 11px ui-monospace, SFMono-Regular, Consolas, monospace";
      glowContext.textAlign = "center";
      glowContext.textBaseline = "middle";
      glowContext.fillStyle = color;
      
      
      glowContext.filter = `blur(${(3 + profile.glow * 8) / 2}px)`;
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col <= lit; col++) {
          const signal = signalAt(col, row, phase);
          glowContext.globalAlpha = .35 + signal * .65;
          glowContext.fillText(glyphAt(signal), 12 + (col + .5) * step, height / 2 + (row - 1) * 14);
        }
      }
      glowContext.globalAlpha = 1;
      glowContext.filter = "none";
    }

    
    
    function ensureGlow(phase: number, animated: boolean) {
      const turn = Math.PI * 2;
      const cycle = ((phase % turn) + turn) % turn;
      const bucket = animated ? Math.floor((cycle / turn) * GLOW_PHASES) : 0;
      if (bucket === glowPhase) return;
      glowPhase = bucket;
      
      
      buildGlow(animated ? ((bucket + 0.5) / GLOW_PHASES) * turn : 0);
    }
    function paint(now: number, animated: boolean) {
      if (!context || !rail || !canvas) return;
      const { columns, step } = layout();
      const phase = animated ? now / 1000 * profile.speed : 0;
      ensureGlow(phase, animated);
      context.clearRect(0, 0, width, height);
      context.globalAlpha = 1;
      if (color && canBlurSilhouette) context.drawImage(glowCanvas, 0, 0, width, height);
      context.font = "500 11px ui-monospace, SFMono-Regular, Consolas, monospace";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = color;
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < columns; col++) {
          const signal = signalAt(col, row, phase);
          const lit = col <= Math.round((columns - 1) * ratio);
          context.globalAlpha = lit ? .35 + signal * .65 : .12 + signal * .17;
          context.fillText(glyphAt(signal), 12 + (col + .5) * step, height / 2 + (row - 1) * 14);
        }
      }
      if (animated && now - lastBurst > 160 - ALL_REASONING_EFFORTS.indexOf(effort) * 19) {
        lastBurst = now;
        const x = effort === "max" && !dragging ? 16 + Math.random() * (width - 32) : 28 + (width - 56) * ratio;
        for (let i = 0; i < profile.count; i++) {
          particles.push({ x, y: height / 2 + (Math.random() - .5) * 22, vx: (Math.random() - .5) * profile.travel, vy: (Math.random() - .5) * profile.travel, born: now, life: 280 + Math.random() * 280 });
        }
      }
      if (animated && effort === "max" && impactRef.current > emittedImpactRef.current) {
        emittedImpactRef.current = impactRef.current;
        for (let i = 0; i < 42; i++) {
          const angle = i / 42 * Math.PI * 2;
          particles.push({ x: width - 28, y: height / 2, vx: Math.cos(angle) * 64, vy: Math.sin(angle) * 32, born: now, life: 520 });
        }
      }
      particles = particles.filter(p => now - p.born < p.life);
      for (const particle of particles) {
        const age = (now - particle.born) / particle.life;
        context.globalAlpha = (1 - age) * .85;
        context.fillRect(Math.round((particle.x + particle.vx * age) / 3) * 3, Math.round((particle.y + particle.vy * age + age * age * 14) / 3) * 3, 2, 2);
      }
      context.globalAlpha = 1;
    }
    function resize() {
      if (!canvas || !rail || !context) return;
      width = rail.clientWidth || 214;
      height = rail.clientHeight || 56;
      pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      color = getComputedStyle(canvas).color;
      glowPhase = -1;
      paint(performance.now(), active);
    }
    resize();
    const stopResize = observeResize(rail, resize);
    const retint = () => {
      color = getComputedStyle(canvas).color;
      glowPhase = -1;
      paint(performance.now(), active);
    };
    const themeObserver = new MutationObserver(retint);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    
    
    const forcedColors = window.matchMedia?.("(forced-colors: active)") ?? null;
    const stopForced = listen(forcedColors, "change", retint);
    
    
    let stopFrames: (() => void) | undefined;
    if (active) {
      stopFrames = subscribeFrame((now) => {
        if (now - lastPaint < 1000 / (8 + ALL_REASONING_EFFORTS.indexOf(effort) * 5)) return;
        paint(now, true);
        lastPaint = now;
      });
    }
    return () => {
      stopFrames?.();
      stopResize?.();
      themeObserver.disconnect();
      stopForced?.();
      context.clearRect(0, 0, width, height);
    };
  }, [effort, ratio, mode, dragging]);

  return (
    <div className="composer-effort-control" data-motion={mode} ref={animateChange}>
      <h2 className="composer-effort-heading">
        <span className="sr-only" aria-live="polite">{effort}</span>
        <div ref={titleRef} className="composer-effort-title-track" aria-hidden="true">
          <div ref={entryRef} className={`composer-effort-title-item${effort === "max" ? " is-max" : ""}`}>
            <span className="composer-effort-title-text" hidden={effort === "max"}>{effort}</span>
            <span className="composer-effort-title-text" hidden={effort !== "max"}>max</span>
          </div>
        </div>
      </h2>
      <div ref={attachRail} className="composer-effort-rail">
        <canvas ref={attachCanvas} className="composer-effort-ascii" aria-hidden="true" />
        <span className="composer-effort-thumb" aria-hidden="true" style={{ left: ratio === .5 ? "50%" : `calc(28px + (100% - 56px) * ${ratio})` }}>#</span>
        <div className="composer-effort-impact" aria-hidden="true"><span ref={ringRef} className="composer-effort-impact-ring" /></div>
        <input
          type="range"
          className="composer-effort-range"
          min={0}
          max={Math.max(0, levels.length - 1)}
          step={1}
          value={index}
          aria-label={label}
          aria-valuetext={`${effort} (${REASONING_EFFORT_LABELS[effort]})`}
          disabled={disabled || levels.length <= 1}
          onChange={event => {
            if (disabled || levels.length <= 1) return;
            const next = levels[Number(event.currentTarget.value)];
            if (next && next !== effort) onChange(next);
          }}
          onPointerDown={event => {
            if (disabled || levels.length <= 1 || event.button !== 0) return;
            setDragging(true);
            if (event.nativeEvent.isTrusted) event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onLostPointerCapture={() => setDragging(false)}
          onBlur={() => setDragging(false)}
        />
      </div>
    </div>
  );
}
