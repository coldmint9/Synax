import { describe, expect, it } from "vitest";
import { FLOW_MEMBER_SHAPES } from "../../../../../../packages/contracts/flow";
import {
  Q_AVATAR_CYCLE_BLEND_MS,
  Q_AVATAR_CYCLE_PHASE_MS,
  Q_AVATAR_CYCLE_STATES,
  Q_AVATAR_DEFAULT_FILL,
  Q_AVATAR_EYE_FILL,
  Q_AVATAR_EYE_HEIGHT,
  Q_AVATAR_EYE_WIDTH,
  Q_AVATAR_REST_YAW,
  Q_AVATAR_SPIN_MS,
  createQAvatarBody,
  frameQAvatar,
  applyHireGaze,
  hashQAvatarSeed,
  hireCyclePhase,
  isQAvatarSpinState,
  projectedSilhouette,
  qAvatarFill,
  qAvatarFlipYaw,
  qAvatarProjectedWidth,
  qAvatarHappyEyePath,
  restHireGaze,
  restQAvatar,
  stepQAvatar,
} from "./qAvatarMath";

describe("qAvatarMath", () => {
  it("paints the default cloud cream when a bot has no hue or role tint", () => {
    expect(qAvatarFill(undefined)).toBe(Q_AVATAR_DEFAULT_FILL);
    expect(qAvatarFill(null)).toBe(Q_AVATAR_DEFAULT_FILL);
    expect(createQAvatarBody({ seed: "yun" }).color).toBe(Q_AVATAR_DEFAULT_FILL);
    expect(createQAvatarBody({ seed: "yun" }).shape).toBe("cloud");
  });

  it("uses the accepted role fills and keeps an unknown hue as a soft pastel", () => {
    expect(qAvatarFill(210)).toBe("#6aa6ea");
    expect(qAvatarFill(55)).toBe(Q_AVATAR_DEFAULT_FILL);
    expect(qAvatarFill(262)).toBe("#b8a6ff");
    expect(qAvatarFill(42)).toBe("#f0b45a");
    expect(qAvatarFill(200)).toBe("#7c9cff");
    expect(qAvatarFill(10)).toBe("hsl(10 46% 74%)");
  });

  it("derives a stable phase from the bot id so the same face matches everywhere", () => {
    expect(hashQAvatarSeed("a1")).toBe(hashQAvatarSeed("a1"));
    expect(hashQAvatarSeed("a1")).not.toBe(hashQAvatarSeed("a2"));
    const left = createQAvatarBody({ seed: "a1", hue: 10 });
    const right = createQAvatarBody({ seed: "a1", hue: 10 });
    expect(left.time).toBe(right.time);
    expect(left.nextBlink).toBe(right.nextBlink);
    expect(frameQAvatar(left)).toEqual(frameQAvatar(right));
    expect(createQAvatarBody({ seed: "a2", hue: 10 }).time).not.toBe(left.time);
  });

  it("draws capsule eyes at the prototype 18×26 proportion on the default cloud", () => {
    const body = createQAvatarBody({ seed: "a1", preview: true, reducedMotion: true });
    restQAvatar(body);
    const frame = frameQAvatar(body);
    expect(frame.path.startsWith("M ")).toBe(true);
    expect(frame.path.endsWith("Z")).toBe(true);
    expect(frame.eyes[0].width).toBeGreaterThan(14);
    expect(frame.eyes[0].width).toBeLessThanOrEqual(Q_AVATAR_EYE_WIDTH);
    expect(frame.eyes[0].height).toBeGreaterThan(20);
    expect(frame.eyes[0].height).toBeLessThanOrEqual(Q_AVATAR_EYE_HEIGHT);
    expect(frame.eyes[1].width).toBeGreaterThan(14);
    expect(frame.eyes[0].x).not.toBe(frame.eyes[1].x);
  });

  it("freezes blink and motion when reduced-motion or preview is set", () => {
    const reduced = createQAvatarBody({ seed: "a1", reducedMotion: true });
    const before = frameQAvatar(reduced);
    stepQAvatar(reduced, 32);
    stepQAvatar(reduced, 32);
    expect(reduced.blink).toBe(0);
    expect(frameQAvatar(reduced)).toEqual(before);

    const preview = createQAvatarBody({ seed: "a1", preview: true });
    preview.time = preview.nextBlink;
    stepQAvatar(preview, 16);
    expect(preview.blink).toBe(0);
    expect(preview.nextBlink).toBe(Number.POSITIVE_INFINITY);
  });
  it("looks toward a nearby pointer without flattening the body, and rests when it leaves", () => {
    const body = createQAvatarBody({ seed: "hire", color: "#6aa6ea" });
    const svg = {
      createSVGPoint: () => ({ x: 0, y: 0, matrixTransform: () => ({ x: 40, y: 10 }) }),
      getScreenCTM: () => ({ inverse: () => ({}) }),
    };
    const host = { left: 24, top: 24, width: 152, height: 152 };
    applyHireGaze(body, 100, 100, svg, host);
    expect(body.hover).toBe(0);
    expect(body.press).toBe(0);
    expect(body.tmx).toBeCloseTo(40 / 90);
    expect(body.tmy).toBeCloseTo(10 / 90);
    applyHireGaze(body, 800, 800, svg, host);
    expect(body.hover).toBe(0);
    expect(body.tmx).toBe(0);
    expect(body.tmy).toBe(0);
    applyHireGaze(body, 100, 100, svg, host);
    restHireGaze(body);
    expect(body.hover).toBe(0);
    expect(body.press).toBe(0);
  });

  it("blends the hire cycle wrap without a per-frame hitch in rot or scale", () => {
    const body = createQAvatarBody({ seed: "cycle", cycle: true });
    const wrapAt = Q_AVATAR_CYCLE_STATES.length * Q_AVATAR_CYCLE_PHASE_MS;
    
    body.time = wrapAt - Q_AVATAR_CYCLE_BLEND_MS - 640;
    for (let i = 0; i < 40; i += 1) stepQAvatar(body, 16);
    const before = hireCyclePhase(body.time);
    expect(before.from).toBe("done");
    expect(before.blend).toBe(0);

    let prevRot = body.rot;
    let prevScale = body.scale;
    const frames = Math.ceil((Q_AVATAR_CYCLE_BLEND_MS + 480) / 16);
    let sawBlend = false;
    let sawIdle = false;
    for (let i = 0; i < frames; i += 1) {
      const timeBefore = body.time;
      stepQAvatar(body, 16);
      expect(body.time).toBeCloseTo(timeBefore + 16, 8);
      const phase = hireCyclePhase(body.time);
      if (phase.from === "done" && phase.blend > 0) sawBlend = true;
      if (phase.from === "idle" && phase.blend === 0) sawIdle = true;
      expect(Math.abs(body.rot - prevRot)).toBeLessThan(0.8);
      expect(Math.abs(body.scale - prevScale)).toBeLessThan(0.02);
      prevRot = body.rot;
      prevScale = body.scale;
    }
    expect(sawBlend).toBe(true);
    expect(sawIdle).toBe(true);
  });

  it("draws a finite positive silhouette for every hire shape, including the new soft polygons", () => {
    const rest = { n: 0, e: 0, s: 0, w: 0, spread: 1, scale: 1 };
    expect(FLOW_MEMBER_SHAPES).toHaveLength(10);
    for (const shape of FLOW_MEMBER_SHAPES) {
      const body = createQAvatarBody({ seed: `shape:${shape}`, shape, preview: true, reducedMotion: true });
      restQAvatar(body);
      const frame = frameQAvatar(body);
      expect(frame.path.startsWith("M ")).toBe(true);
      expect(frame.path.endsWith("Z")).toBe(true);
      expect(frame.path).not.toMatch(/NaN|Infinity/);
      const outline = projectedSilhouette(shape, rest, 0, 0);
      for (const { x, y } of outline) expect(Math.hypot(x, y)).toBeGreaterThan(20);
      const grown = projectedSilhouette(shape, { ...rest, scale: 1.1 }, 0, 0);
      expect(Math.max(...grown.map(p => p.x))).toBeGreaterThan(Math.max(...outline.map(p => p.x)));
    }
  });

  it("keeps the rounded triangle wide enough for the eye band", () => {
    const rest = { n: 0, e: 0, s: 0, w: 0, spread: 1, scale: 1 };
    const outline = projectedSilhouette("triangle", rest, 0, 0);
    const halfWidth = Math.max(...outline.filter(p => p.y >= -24 && p.y <= -4).map(p => Math.abs(p.x)));
    expect(halfWidth).toBeGreaterThan(36);
  });

  it("keeps plump silhouettes at a hard yaw instead of squeezing to a line", () => {
    const frontCircle = qAvatarProjectedWidth("circle", 0, 0);
    const sideCircle = qAvatarProjectedWidth("circle", Math.PI / 2, 0);
    expect(sideCircle / frontCircle).toBeGreaterThan(0.9);

    const frontCloud = qAvatarProjectedWidth("cloud", 0, 0);
    const sideCloud = qAvatarProjectedWidth("cloud", Math.PI / 2, 0);
    expect(sideCloud / frontCloud).toBeGreaterThan(0.7);

    const frontHex = qAvatarProjectedWidth("hexagon", 0, 0);
    const sideHex = qAvatarProjectedWidth("hexagon", Math.PI / 2, 0);
    expect(sideHex).toBeGreaterThan(36);
    expect(sideHex / frontHex).toBeGreaterThan(0.35);
    const midHex = qAvatarProjectedWidth("hexagon", Math.PI / 4, 0);
    expect(Math.abs(midHex - frontHex)).toBeGreaterThan(2);
  });

  it("slides eyes to the rim of a sphere and hides them on the back", () => {
    const circle = createQAvatarBody({ seed: "spin", shape: "circle", preview: true, reducedMotion: true });
    restQAvatar(circle);
    circle.yaw = 0;
    circle.pitch = 0;
    const front = frameQAvatar(circle);
    expect(front.eyes[0].width).toBeGreaterThan(14);
    expect(front.eyes[1].width).toBeGreaterThan(14);

    circle.yaw = Math.PI / 2;
    const side = frameQAvatar(circle);
    const visible = side.eyes.filter((eye) => eye.width > 1.2).length;
    expect(visible).toBeLessThanOrEqual(1);

    circle.yaw = Math.PI;
    const back = frameQAvatar(circle);
    expect(back.eyes[0].width).toBe(0);
    expect(back.eyes[1].width).toBe(0);

    const hex = createQAvatarBody({ seed: "hex", shape: "hexagon", preview: true, reducedMotion: true });
    restQAvatar(hex);
    hex.yaw = Math.PI / 2;
    hex.pitch = 0;
    const hexSide = frameQAvatar(hex);
    expect(hexSide.eyes[0].width).toBe(0);
    expect(hexSide.eyes[1].width).toBe(0);
  });

  it("returns to the rest yaw after a full flip", () => {
    expect(qAvatarFlipYaw(0)).toBeCloseTo(Q_AVATAR_REST_YAW, 8);
    expect(qAvatarFlipYaw(1)).toBeCloseTo(Q_AVATAR_REST_YAW + Math.PI * 2, 8);
  });

  it("sweeps a working or running head through one full turn per Q_AVATAR_SPIN_MS", () => {
    const startYaw = Q_AVATAR_REST_YAW;
    
    const turnFrames = Q_AVATAR_SPIN_MS / 40;
    expect(turnFrames).toBe(75);
    for (const state of ["working", "running"] as const) {
      expect(isQAvatarSpinState(state)).toBe(true);
      const body = createQAvatarBody({ seed: "spin", state });
      restQAvatar(body);
      expect(body.yaw).toBeCloseTo(startYaw, 8);
      for (let index = 0; index < turnFrames; index += 1) stepQAvatar(body, 40);
      expect(body.yaw - startYaw).toBeGreaterThan(Math.PI * 1.5);
      
      expect(body.yaw - startYaw).toBeCloseTo(Math.PI * 2, 6);
      
      body.yaw = startYaw + Math.PI;
      expect(frameQAvatar(body).eyes.map((eye) => eye.width)).toEqual([0, 0]);
    }

    
    for (const state of ["idle", "thinking", "waiting", "blocked", "done", "analyzing"] as const) {
      expect(isQAvatarSpinState(state)).toBe(false);
      const body = createQAvatarBody({ seed: "spin", state });
      restQAvatar(body);
      for (let index = 0; index < turnFrames; index += 1) stepQAvatar(body, 40);
      expect(body.yaw).toBeCloseTo(startYaw, 8);
    }

    
    expect(qAvatarFlipYaw(1)).toBeCloseTo(Q_AVATAR_REST_YAW + Math.PI * 2, 8);
  });

  it("draws ^ ^ smiling eyes, and no mouth, only on a finished face", () => {
    expect(qAvatarHappyEyePath(0, 40, 20, 6)).toBe("M -10.00 40.00 Q 0.00 28.00 10.00 40.00");

    const done = createQAvatarBody({ seed: "smile", state: "done", preview: true, reducedMotion: true });
    restQAvatar(done);
    const frame = frameQAvatar(done);
    expect("mouth" in frame).toBe(false);
    expect(frame.happyEyes[0]).not.toBe("");
    expect(frame.happyEyes[1]).not.toBe("");
    
    expect(frame.eyes.map((eye) => eye.width)).toEqual([0, 0]);
    const numbers = frame.happyEyes[0].match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(numbers).toHaveLength(6);
    const [startX, startY, controlX, controlY, endX, endY] = numbers as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    
    expect(endY).toBeCloseTo(startY, 5);
    expect(controlY).toBeLessThan(startY);
    expect(endX).toBeGreaterThan(startX);
    expect(controlX).toBeCloseTo((startX + endX) / 2, 1);
    
    const rightNumbers = frame.happyEyes[1].match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(rightNumbers[0]).toBeGreaterThan(endX);

    
    done.yaw = Math.PI;
    const backFrame = frameQAvatar(done);
    expect(backFrame.happyEyes).toEqual(["", ""]);
    for (const state of ["working", "running", "idle", "thinking", "waiting", "blocked"] as const) {
      const plain = createQAvatarBody({ seed: "smile", state, preview: true, reducedMotion: true });
      restQAvatar(plain);
      const plainFrame = frameQAvatar(plain);
      expect(plainFrame.happyEyes).toEqual(["", ""]);
      expect(plainFrame.eyes[0].width).toBeGreaterThan(14);
    }

    
    
    const working = createQAvatarBody({ seed: "smile", state: "working" });
    restQAvatar(working);
    for (let index = 0; index < Q_AVATAR_SPIN_MS / 40; index += 1) stepQAvatar(working, 40);
    expect(frameQAvatar(working).happyEyes).toEqual(["", ""]);

    
    
    const cycle = createQAvatarBody({ seed: "smile", cycle: true });
    const cycleFrames = (time: number) => {
      cycle.time = time;
      return frameQAvatar(cycle);
    };
    const doneStart = Q_AVATAR_CYCLE_STATES.indexOf("done") * Q_AVATAR_CYCLE_PHASE_MS;
    const workingStart = Q_AVATAR_CYCLE_STATES.indexOf("working") * Q_AVATAR_CYCLE_PHASE_MS;
    expect(cycleFrames(workingStart + 320).happyEyes).toEqual(["", ""]);
    const blended = cycleFrames(doneStart - Q_AVATAR_CYCLE_BLEND_MS / 2);
    expect(hireCyclePhase(cycle.time).to).toBe("done");
    expect(blended.happyEyes[0]).toContain("Q");
    expect(cycleFrames(doneStart + 320).happyEyes[0]).toContain("Q");
  });
});
