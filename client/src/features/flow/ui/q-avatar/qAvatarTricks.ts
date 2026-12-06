





const TRICKS = ["hop", "flip", "spin"] as const;
type Trick = (typeof TRICKS)[number];

const DURATION_MS: Record<Trick, number> = {
  hop: 720,
  flip: 1200,
  spin: 800,
};

const hosts = new Set<HTMLElement>();
let armTimer = 0;
let playing: { host: HTMLElement; clear: number } | null = null;
let cursor = 0;

function isEligible(host: HTMLElement): boolean {
  if (typeof document !== "undefined" && document.hidden) return false;
  if (host.getAttribute("data-motion") === "static") return false;
  if (host.getAttribute("data-visible") === "false") return false;
  if (host.getAttribute("data-state") !== "idle") return false;
  if (host.hasAttribute("data-trick-loop")) return false;
  return true;
}

function gapMs(): number {
  return 2400 + (cursor % 5) * 350;
}

function arm(): void {
  if (armTimer || playing) return;
  if (hosts.size === 0) return;
  if (typeof document !== "undefined" && document.hidden) return;
  armTimer = window.setTimeout(tick, gapMs());
}

function clearPlaying(): void {
  if (!playing) return;
  window.clearTimeout(playing.clear);
  if (playing.host.getAttribute("data-trick")) playing.host.removeAttribute("data-trick");
  playing = null;
}

function tick(): void {
  armTimer = 0;
  if (playing) return;
  const candidates = [...hosts].filter(isEligible);
  if (candidates.length === 0) {
    arm();
    return;
  }
  const host = candidates[cursor % candidates.length]!;
  const trick = TRICKS[cursor % TRICKS.length]!;
  cursor += 1;
  host.setAttribute("data-trick", trick);
  playing = {
    host,
    clear: window.setTimeout(() => {
      if (host.getAttribute("data-trick") === trick) host.removeAttribute("data-trick");
      playing = null;
      arm();
    }, DURATION_MS[trick] + 40),
  };
}

function onVisibility(): void {
  if (document.hidden) {
    if (armTimer) {
      window.clearTimeout(armTimer);
      armTimer = 0;
    }
    clearPlaying();
    return;
  }
  arm();
}

let listeningDocument = false;

function ensureDocumentListener(): void {
  if (listeningDocument || typeof document === "undefined") return;
  document.addEventListener("visibilitychange", onVisibility);
  listeningDocument = true;
}

export function subscribeQAvatarTricks(host: HTMLElement): () => void {
  hosts.add(host);
  ensureDocumentListener();
  arm();
  return () => {
    hosts.delete(host);
    if (playing?.host === host) clearPlaying();
    if (hosts.size === 0 && armTimer) {
      window.clearTimeout(armTimer);
      armTimer = 0;
    }
  };
}

export function qAvatarTrickListenerCount(): number {
  return hosts.size;
}
