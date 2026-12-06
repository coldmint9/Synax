





import type { FlowMemberShape } from "../../../../../../packages/contracts/flow";
export type QAvatarShape = FlowMemberShape;

export type QAvatarMotionState =
  | "idle"
  | "thinking"
  | "analyzing"
  | "reading"
  | "searching"
  | "editing"
  | "running"
  | "delegating"
  | "checking"
  | "replying"
  | "working"
  | "waiting"
  | "blocked"
  | "done";

export const Q_AVATAR_VIEWBOX = "-78 -84 156 168";
export const Q_AVATAR_EYE_WIDTH = 18;
export const Q_AVATAR_EYE_HEIGHT = 26;
export const Q_AVATAR_EYE_GAP = 16;
export const Q_AVATAR_DEFAULT_FILL = "#f4f1ea";
export const Q_AVATAR_EYE_FILL = "#171717";



export const Q_AVATAR_DEFAULT_HUE = 210;

export const Q_AVATAR_CREAM_HUE = 55;
export const Q_AVATAR_BLUE_FILL = "#6aa6ea";


export const Q_AVATAR_REST_YAW = (16 * Math.PI) / 180;
export const Q_AVATAR_REST_PITCH = (10 * Math.PI) / 180;

export const Q_AVATAR_FLIP_MS = 1200;

export const Q_AVATAR_SPIN_MS = 3000;


export function qAvatarFlipYaw(progress: number, rest = Q_AVATAR_REST_YAW): number {
  const t = Math.max(0, Math.min(1, progress));
  const pull = (8 * Math.PI) / 180;
  if (t < 0.1) return rest - (t / 0.1) * pull;
  const u = (t - 0.1) / 0.9;
  const ease = u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
  return rest - pull + ease * (Math.PI * 2 + pull);
}


export function isQAvatarSpinState(state: QAvatarMotionState): boolean {
  return state === "working" || state === "running";
}

export const Q_AVATAR_ROLE_FILLS: Readonly<Record<number, string>> = {
  [Q_AVATAR_DEFAULT_HUE]: Q_AVATAR_BLUE_FILL,
  [Q_AVATAR_CREAM_HUE]: Q_AVATAR_DEFAULT_FILL,
  262: "#b8a6ff",
  168: "#62c2b3",
  42: "#f0b45a",
  12: "#ef7a6a",
  320: "#f08cb4",
  200: "#7c9cff",
  96: "#6ccf7a",
  292: "#d29bff",
  6: "#ef8a62",
};

export function qAvatarFill(hue?: number | null): string {
  if (hue == null || !Number.isFinite(hue)) return Q_AVATAR_DEFAULT_FILL;
  const wrapped = ((Math.round(hue) % 360) + 360) % 360;
  return Q_AVATAR_ROLE_FILLS[wrapped] ?? `hsl(${wrapped} 46% 74%)`;
}


export function hashQAvatarSeed(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export interface QAvatarBody {
  seed: string;
  shape: QAvatarShape;
  color: string;
  state: QAvatarMotionState;
  
  cycle: boolean;
  preview: boolean;
  reducedMotion: boolean;
  tmx: number;
  tmy: number;
  mx: number;
  my: number;
  px: number;
  py: number;
  hover: number;
  press: number;
  rot: number;
  squashX: number;
  squashY: number;
  blink: number;
  nextBlink: number;
  time: number;
  n: number;
  e: number;
  s: number;
  w: number;
  spread: number;
  scale: number;
  pullX: number;
  pullY: number;
  pullR: number;
  pullAmt: number;
  localX: number;
  localY: number;
  
  yaw: number;
  pitch: number;
}






export function qAvatarHappyEyePath(cx: number, cy: number, width: number, rise: number): string {
  const half = width / 2;
  const y = cy.toFixed(2);
  const control = (cy - rise * 2).toFixed(2);
  return `M ${(cx - half).toFixed(2)} ${y} Q ${cx.toFixed(2)} ${control} ${(cx + half).toFixed(2)} ${y}`;
}

export interface QAvatarFrame {
  path: string;
  fill: string;
  faceTransform: string;
  eyes: readonly [
    { x: number; y: number; width: number; height: number; rx: number },
    { x: number; y: number; width: number; height: number; rx: number },
  ];
  



  happyEyes: readonly [string, string];
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const REST_POSE = {
  tmx: 0,
  tmy: 0,
  mx: 0,
  my: 0,
  px: 0,
  py: 0,
  hover: 0,
  press: 0,
  rot: 0,
  squashX: 1,
  squashY: 1,
  blink: 0,
  n: 0,
  e: 0,
  s: 0,
  w: 0,
  spread: 1,
  scale: 1,
  pullX: 0,
  pullY: 0,
  pullR: 0,
  pullAmt: 0,
  localX: 0,
  localY: 0,
  yaw: Q_AVATAR_REST_YAW,
  pitch: Q_AVATAR_REST_PITCH,
};

export function createQAvatarBody(options: {
  seed: string;
  shape?: QAvatarShape;
  color?: string;
  hue?: number | null;
  state?: QAvatarMotionState;
  cycle?: boolean;
  preview?: boolean;
  reducedMotion?: boolean;
}): QAvatarBody {
  const hash = hashQAvatarSeed(options.seed || "bot");
  const preview = Boolean(options.preview);
  const reducedMotion = Boolean(options.reducedMotion);
  return {
    seed: options.seed || "bot",
    shape: options.shape ?? "cloud",
    color: options.color ?? qAvatarFill(options.hue),
    state: options.state ?? "idle",
    cycle: Boolean(options.cycle) && !preview && !reducedMotion,
    preview,
    reducedMotion,
    ...REST_POSE,
    nextBlink: preview || reducedMotion ? Number.POSITIVE_INFINITY : 2800 + (hash % 3200),
    time: 600 + (hash % 800),
  };
}

function circles(
  theta: number,
  pts: readonly (readonly [number, number])[],
  rads: readonly number[],
): number {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  let max = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [cx, cy] = pts[i]!;
    const r = rads[i]!;
    const proj = cx * c + cy * s;
    const d2 = cx * cx + cy * cy;
    const disc = r * r - (d2 - proj * proj);
    if (disc >= 0) max = Math.max(max, proj + Math.sqrt(Math.max(0, disc)));
  }
  return max;
}



type ContourShape = Exclude<QAvatarShape, "cloud" | "circle">;
type Knot = readonly [number, number];
const contours: Record<ContourShape, readonly Knot[]> = {
  clover: [
    [0, -47], [23, -63], [48, -60], [63, -38], [59, -17], [48, 0],
    [63, 23], [60, 47], [39, 63], [17, 59], [0, 48],
    [-23, 63], [-48, 60], [-63, 38], [-59, 17], [-48, 0],
    [-63, -23], [-60, -47], [-39, -63], [-17, -59],
  ],
  pill: [
    [-47, -39], [-12, -49], [24, -59], [51, -54], [69, -37], [76, -12],
    [70, 12], [51, 29], [17, 40], [-21, 51], [-47, 49], [-67, 34], [-75, 10], [-70, -17],
  ],
  teardrop: [
    [-29, -71], [-15, -69], [11, -51], [41, -25], [59, 3], [60, 30],
    [47, 53], [23, 67], [-6, 69], [-34, 61], [-54, 40], [-60, 13], [-55, -21], [-43, -54],
  ],
  triangle: [
    [-12, -67], [6, -70], [23, -58], [45, -24], [65, 13], [70, 36], [61, 52],
    [38, 59], [0, 60], [-36, 58], [-60, 51], [-68, 33], [-61, 9], [-38, -32],
  ],
  square: [
    [-42, -61], [-3, -64], [37, -63], [56, -55], [63, -36], [64, 2], [62, 40],
    [54, 57], [33, 64], [-6, 64], [-43, 61], [-59, 51], [-64, 30], [-64, -9], [-60, -44],
  ],
  diamond: [
    [-12, -67], [3, -73], [18, -66], [46, -39], [67, -13], [72, 2], [65, 17],
    [38, 46], [12, 68], [-3, 73], [-18, 66], [-46, 39], [-67, 13], [-72, -2], [-65, -17], [-38, -46],
  ],
  hexagon: [
    [-17, -65], [18, -65], [36, -60], [49, -44], [66, -14], [70, 2], [63, 20],
    [45, 48], [32, 60], [15, 64], [-20, 64], [-37, 58], [-50, 41], [-66, 13],
    [-70, -4], [-63, -22], [-46, -49], [-34, -61],
  ],
  bean: [
    [-6, -39], [17, -54], [40, -60], [61, -51], [72, -30], [73, -3], [62, 25],
    [39, 48], [10, 61], [-21, 62], [-49, 51], [-68, 30], [-74, 6], [-67, -17], [-47, -30], [-25, -32],
  ],
};

function catmullPath(pts: readonly { x: number; y: number }[]): string {
  const n = pts.length;
  let d = "";
  for (let i = 0; i < n; i += 1) {
    const p0 = pts[(i - 1 + n) % n]!;
    const p1 = pts[i]!;
    const p2 = pts[(i + 1) % n]!;
    const p3 = pts[(i + 2) % n]!;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    if (i === 0) d += `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
    d += `C ${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return `${d}Z`;
}

function rotatePoint(x: number, y: number, z: number, yaw: number, pitch: number) {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y1 = y * cp - z * sp;
  const z1 = y * sp + z * cp;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return { x: x * cy + z1 * sy, y: y1, z: -x * sy + z1 * cy };
}

function samplePolar(count: number, radiusAt: (theta: number) => number): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < count; i += 1) {
    const theta = -Math.PI / 2 + (i / count) * Math.PI * 2;
    const r = radiusAt(theta);
    pts.push({ x: Math.cos(theta) * r, y: Math.sin(theta) * r });
  }
  return pts;
}

function shapeBalls(
  shape: "circle" | "cloud",
  lobe: Pick<QAvatarBody, "n" | "e" | "s" | "w" | "spread" | "scale">,
): Array<{ x: number; y: number; z: number; r: number }> {
  const L = lobe;
  if (shape === "circle") return [{ x: 0, y: 0, z: 0, r: 78 * L.scale }];
  const d = 28 * L.scale;
  return [
    { x: -d * 1.3, y: 8, z: 14, r: 40 * L.scale },
    { x: 0, y: -d * 0.9 + L.n, z: 22, r: 44 * L.scale },
    { x: d * 1.3, y: 6, z: 8, r: 38 * L.scale },
    { x: 0, y: d * 0.7, z: -16, r: 42 * L.scale },
    { x: 0, y: 10, z: 0, r: 30 * L.scale },
  ];
}

const SLAB_DEPTH = 40;

export function projectedSilhouette(
  shape: QAvatarShape,
  lobe: Pick<QAvatarBody, "n" | "e" | "s" | "w" | "spread" | "scale">,
  yaw: number,
  pitch: number,
): { x: number; y: number }[] {
  if (shape === "cloud" || shape === "circle") {
    const projected = shapeBalls(shape, lobe).map((ball) => {
      const point = rotatePoint(ball.x, ball.y, ball.z, yaw, pitch);
      return { cx: point.x, cy: point.y, r: ball.r };
    });
    return samplePolar(64, (theta) =>
      circles(
        theta,
        projected.map((item) => [item.cx, item.cy] as const),
        projected.map((item) => item.r),
      ),
    );
  }
  const cosYaw = Math.cos(yaw);
  const cosPitch = Math.cos(pitch);
  const facing = Math.abs(cosYaw * cosPitch);
  
  
  return contours[shape].map(([x, y]) => {
    const length = Math.hypot(x, y);
    const frontX = x * lobe.scale + (x > 0 ? lobe.e : lobe.w) * Math.abs(x) / length;
    const frontY = y * lobe.scale + (y > 0 ? lobe.s : lobe.n) * Math.abs(y) / length;
    return {
      x: (cosYaw < 0 ? -1 : 1) * lerp(x / length * SLAB_DEPTH * lobe.scale, frontX, facing),
      y: (cosPitch < 0 ? -1 : 1) * lerp(y / length * 62 * lobe.scale, frontY, facing),
    };
  });
}

function boundsWidth(pts: readonly { x: number; y: number }[]): number {
  let minX = Infinity;
  let maxX = -Infinity;
  for (const point of pts) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
  }
  return maxX - minX;
}


export function qAvatarProjectedWidth(
  shape: QAvatarShape,
  yaw: number,
  pitch = Q_AVATAR_REST_PITCH,
): number {
  const rest = { n: 0, e: 0, s: 0, w: 0, spread: 1, scale: 1 };
  return boundsWidth(projectedSilhouette(shape, rest, yaw, pitch));
}

function hiddenEye() {
  return { x: 0, y: 0, width: 0, height: 0, rx: 0 };
}

function projectEye(
  localX: number,
  localY: number,
  localZ: number,
  yaw: number,
  pitch: number,
  width: number,
  height: number,
  onFrontPlane: boolean,
): { x: number; y: number; width: number; height: number; rx: number } {
  const point = rotatePoint(localX, localY, localZ, yaw, pitch);
  const facing = onFrontPlane ? Math.cos(yaw) * Math.cos(pitch) : point.z / Math.max(Math.hypot(localX, localY, localZ), 1);
  if (facing <= 0.08 || point.z <= 3) return hiddenEye();
  const sx = Math.max(0, Math.min(1, facing));
  const w = Math.max(1, width * sx);
  const h = Math.max(1.2, height * (0.5 + 0.5 * sx));
  if (w < 1.2) return hiddenEye();
  return { x: point.x - w / 2, y: point.y - h / 2, width: w, height: h, rx: Math.min(w, h) / 2 };
}

function statePose(state: QAvatarMotionState, time: number) {
  switch (state) {
    case "thinking":
      return { rot: -8, bobN: 4, sway: 0, energy: 0.5, lookY: -0.2, squint: 0 };
    case "working":
    case "running":
      return {
        rot: Math.sin(time * 0.012) * 4,
        bobN: Math.sin(time * 0.014) * 5,
        sway: Math.sin(time * 0.012) * 3,
        energy: 1.1,
        lookY: 0,
        squint: 0,
      };
    case "waiting":
      return {
        rot: Math.sin(time * 0.0026) * 7,
        bobN: 2,
        sway: Math.sin(time * 0.0026) * 6,
        energy: 0.45,
        lookY: 0,
        squint: 0,
      };
    case "blocked":
      return {
        rot: Math.sin(time * 0.06) * 1.8,
        bobN: 0,
        sway: Math.sin(time * 0.05) * 2,
        energy: 0.25,
        lookY: 0.1,
        squint: 0,
      };
    case "done":
      return { rot: 0, bobN: 1, sway: 0, energy: 0.25, lookY: 0, squint: 0.28 };
    default:
      return {
        rot: Math.sin(time * 0.0015) * 1.6,
        bobN: Math.sin(time * 0.0022) * 2.2,
        sway: 0,
        energy: 0.35,
        lookY: 0,
        squint: 0,
      };
  }
}

export const Q_AVATAR_CYCLE_STATES: readonly QAvatarMotionState[] = [
  "idle",
  "thinking",
  "working",
  "waiting",
  "blocked",
  "done",
];

export const Q_AVATAR_CYCLE_DWELL_MS = 3200;

export const Q_AVATAR_CYCLE_BLEND_MS = 1000;
export const Q_AVATAR_CYCLE_PHASE_MS = Q_AVATAR_CYCLE_DWELL_MS + Q_AVATAR_CYCLE_BLEND_MS;

const smoothstep = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

export interface QAvatarCyclePhase {
  from: QAvatarMotionState;
  to: QAvatarMotionState;
  
  blend: number;
  state: QAvatarMotionState;
}


export function hireCyclePhase(time: number): QAvatarCyclePhase {
  const count = Q_AVATAR_CYCLE_STATES.length;
  const total = count * Q_AVATAR_CYCLE_PHASE_MS;
  const t = ((time % total) + total) % total;
  const index = Math.min(count - 1, Math.floor(t / Q_AVATAR_CYCLE_PHASE_MS));
  const local = t - index * Q_AVATAR_CYCLE_PHASE_MS;
  const blend = local <= Q_AVATAR_CYCLE_DWELL_MS
    ? 0
    : smoothstep((local - Q_AVATAR_CYCLE_DWELL_MS) / Q_AVATAR_CYCLE_BLEND_MS);
  const from = Q_AVATAR_CYCLE_STATES[index]!;
  const to = Q_AVATAR_CYCLE_STATES[(index + 1) % count]!;
  return { from, to, blend, state: blend >= 1 ? to : from };
}

type AvatarPose = ReturnType<typeof statePose>;

function mixPose(a: AvatarPose, b: AvatarPose, t: number): AvatarPose {
  return {
    rot: lerp(a.rot, b.rot, t),
    bobN: lerp(a.bobN, b.bobN, t),
    sway: lerp(a.sway, b.sway, t),
    energy: lerp(a.energy, b.energy, t),
    lookY: lerp(a.lookY, b.lookY, t),
    squint: lerp(a.squint, b.squint, t),
  };
}


export function poseQAvatar(body: QAvatarBody): AvatarPose {
  if (body.cycle && !body.preview && !body.reducedMotion) {
    const phase = hireCyclePhase(body.time);
    const pose = mixPose(statePose(phase.from, body.time), statePose(phase.to, body.time), phase.blend);
    
    return { ...pose, energy: Math.max(pose.energy, 0.32) };
  }
  return statePose(body.state, body.time);
}

function happyEyeAmount(body: QAvatarBody): number {
  if (body.cycle && !body.preview) {
    const phase = hireCyclePhase(body.time);
    return lerp(Number(phase.from === "done"), Number(phase.to === "done"), phase.blend);
  }
  return Number(body.state === "done");
}

function deformPoint(x: number, y: number, body: QAvatarBody): { x: number; y: number } {
  const rot = (body.rot * Math.PI) / 180;
  const cs = Math.cos(rot);
  const sn = Math.sin(rot);
  let px = (x * cs - y * sn) * body.squashX;
  let py = (x * sn + y * cs) * body.squashY;
  if (body.pullAmt > 0.2 && body.pullR > 1) {
    const dx = px - body.pullX;
    const dy = py - body.pullY;
    const d = Math.hypot(dx, dy) + 0.0001;
    const g = Math.exp(-(d * d) / (2 * body.pullR * body.pullR));
    if (body.press) {
      const dl = Math.hypot(body.pullX, body.pullY) || 1;
      const push = g * body.pullAmt;
      px += (dx / d) * push * 0.15 - (body.pullX / dl) * push * 0.55;
      py += (dy / d) * push * 0.15 - (body.pullY / dl) * push * 0.55;
      px += (-body.pullX / dl) * (1 - g) * body.pullAmt * 0.12;
      py += (-body.pullY / dl) * (1 - g) * body.pullAmt * 0.12;
    } else {
      px += (body.pullX - px) * g * 0.18;
      py += (body.pullY - py) * g * 0.18;
    }
  }
  return { x: px, y: py };
}


export function restQAvatar(body: QAvatarBody): void {
  Object.assign(body, REST_POSE);
  body.nextBlink = Number.POSITIVE_INFINITY;
}

export function stepQAvatar(body: QAvatarBody, dt: number): void {
  if (body.reducedMotion) {
    restQAvatar(body);
    return;
  }
  body.time += dt;
  
  
  
  
  if (!body.cycle && isQAvatarSpinState(body.state)) {
    body.yaw += (dt * (Math.PI * 2)) / Q_AVATAR_SPIN_MS;
  }
  const k = 1 - Math.pow(0.0015, dt / 16);
  
  const poseK = body.cycle ? 1 - Math.pow(0.04, dt / 16) : k;
  body.mx = lerp(body.mx, body.tmx, k);
  body.my = lerp(body.my, body.tmy, k);
  const pose = poseQAvatar(body);
  if (body.cycle) body.state = hireCyclePhase(body.time).state;
  const breathe = Math.sin(body.time * 0.0024) * 0.012 * pose.energy
    + (body.cycle ? Math.sin(body.time * 0.0016) * 0.006 : 0);
  body.scale = lerp(body.scale, 1 + breathe, poseK);
  body.spread = lerp(body.spread, 1 + Math.sin(body.time * 0.0018) * (body.cycle ? 0.036 : 0.03), poseK);
  body.n = lerp(body.n, pose.bobN + -body.my * 8 * body.hover, poseK);
  body.s = lerp(body.s, body.my * 6 * body.hover, poseK);
  body.e = lerp(body.e, body.mx * 8 * body.hover + pose.sway, poseK);
  body.w = lerp(body.w, -body.mx * 8 * body.hover - pose.sway, poseK);
  body.rot = lerp(body.rot, pose.rot + body.mx * 10 * (0.35 + body.hover), poseK);
  const press = body.press;
  body.squashX = lerp(
    body.squashX,
    1 +
      body.mx * 0.04 -
      press * 0.06 +
      (body.state === "working" ? Math.sin(body.time * 0.014) * 0.03 : 0),
    k * 1.2,
  );
  body.squashY = lerp(
    body.squashY,
    1 - body.mx * 0.02 - press * 0.08 + Math.abs(body.my) * 0.03 * body.hover,
    k * 1.2,
  );
  body.px = lerp(body.px, clamp(body.mx * 0.7, -0.85, 0.85), k * 1.2);
  body.py = lerp(
    body.py,
    clamp(body.my * 0.55 + pose.lookY * (1 - body.hover * 0.5), -0.7, 0.7),
    k * 1.2,
  );
  body.pullX = lerp(body.pullX, body.localX, k * 1.1);
  body.pullY = lerp(body.pullY, body.localY, k * 1.1);
  body.pullR = lerp(body.pullR, body.hover > 0.05 ? 55 : 0, k);
  body.pullAmt = lerp(body.pullAmt, body.press ? 26 : body.hover * 8, k * 1.3);
  if (!body.preview && body.time >= body.nextBlink && body.blink <= 0) {
    body.blink = 1;
    const hash = hashQAvatarSeed(`${body.seed}:${Math.floor(body.time)}`);
    body.nextBlink = body.time + 1600 + (hash % 2600);
  }
  if (body.preview) {
    body.blink = 0;
    body.nextBlink = Number.POSITIVE_INFINITY;
  } else {
    body.blink = Math.max(0, body.blink - dt / 80);
  }
}

export function frameQAvatar(body: QAvatarBody): QAvatarFrame {
  const yaw = body.yaw;
  const pitch = body.pitch;
  const pts = projectedSilhouette(body.shape, body, yaw, pitch).map((point) =>
    deformPoint(point.x, point.y, body),
  );
  const squint = body.reducedMotion ? 0 : poseQAvatar(body).squint;
  const smile = happyEyeAmount(body);
  const eyeH =
    Q_AVATAR_EYE_HEIGHT *
    (1 - 0.22 * (body.reducedMotion ? 0 : smile)) *
    (1 - body.blink * 0.7) *
    (1 - squint);
  const height = Math.max(2.2, eyeH);
  const width = Q_AVATAR_EYE_WIDTH;
  const eyeY = -6 + body.py * 10;
  const eyeSpread = Q_AVATAR_EYE_GAP / 2 + width / 2;
  const onFront = body.shape !== "cloud" && body.shape !== "circle";
  const radius = 62 * body.scale;
  const depth = (SLAB_DEPTH - Q_AVATAR_EYE_WIDTH / 2) * body.scale;
  const place = (side: number) => {
    const lx = side * eyeSpread + body.px * 14 - (body.shape === "teardrop" ? 7 : 0);
    const ly = eyeY;
    const lz = onFront ? depth : Math.sqrt(Math.max(4, radius * radius - lx * lx - ly * ly));
    return projectEye(lx, ly, lz, yaw, pitch, width, height, onFront);
  };
  const eyes: QAvatarFrame["eyes"] = [place(-1), place(1)];
  
  
  const happy = smile >= 0.5;
  const arc = (eye: QAvatarFrame["eyes"][number]): string =>
    eye.width <= 0
      ? ""
      : qAvatarHappyEyePath(
          eye.x + eye.width / 2,
          eye.y + eye.height / 2 + 4,
          eye.width,
          Math.min(8, eye.height * 0.3),
        );
  const happyEyes: QAvatarFrame["happyEyes"] = happy ? [arc(eyes[0]), arc(eyes[1])] : ["", ""];
  return {
    path: catmullPath(pts),
    fill: body.color,
    faceTransform: "",
    eyes: happy ? [hiddenEye(), hiddenEye()] : eyes,
    happyEyes,
  };
}

export function pointerToAvatarLocal(
  clientX: number,
  clientY: number,
  svg: { createSVGPoint?: () => SVGPoint; getScreenCTM?: () => DOMMatrix | null },
): { x: number; y: number } | null {
  if (typeof svg.createSVGPoint !== "function" || typeof svg.getScreenCTM !== "function") {
    return null;
  }
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  const local = point.matrixTransform(ctm.inverse());
  return { x: local.x, y: local.y };
}

export function aimQAvatar(body: QAvatarBody, local: { x: number; y: number } | null): void {
  if (!local) return;
  body.localX = local.x;
  body.localY = local.y;
  body.tmx = clamp(local.x / 90, -1, 1);
  body.tmy = clamp(local.y / 90, -1, 1);
}


export const HIRE_GAZE_RADIUS = 180;
export const HIRE_GAZE_INNER = 80;


export function applyHireGaze(
  body: QAvatarBody,
  clientX: number,
  clientY: number,
  svg: { createSVGPoint?: () => SVGPoint; getScreenCTM?: () => DOMMatrix | null },
  host: { left: number; top: number; width: number; height: number },
  preview = false,
): void {
  if (preview) return;
  const dist = Math.hypot(clientX - (host.left + host.width / 2), clientY - (host.top + host.height / 2));
  if (dist > HIRE_GAZE_RADIUS) {
    restHireGaze(body);
    return;
  }
  const amt = dist <= HIRE_GAZE_INNER ? 1 : 1 - (dist - HIRE_GAZE_INNER) / (HIRE_GAZE_RADIUS - HIRE_GAZE_INNER);
  const local = pointerToAvatarLocal(clientX, clientY, svg);
  
  
  body.hover = 0;
  if (!local) return;
  body.tmx = clamp(local.x / 90, -1, 1) * amt;
  body.tmy = clamp(local.y / 90, -1, 1) * amt;
}

export function restHireGaze(body: QAvatarBody): void {
  body.hover = 0;
  body.press = 0;
  body.tmx = 0;
  body.tmy = 0;
}

