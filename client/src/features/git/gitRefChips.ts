import type { CSSProperties } from "react";

export type GitRefKind = "head" | "local" | "remote" | "tag";

export function classifyGitRef(ref: string): GitRefKind {
  const value = ref.trim();
  if (value === "HEAD" || value === "refs/HEAD") return "head";
  if (value.startsWith("refs/tags/") || value.startsWith("tags/")) return "tag";
  if (value.startsWith("refs/remotes/") || value.startsWith("origin/")) {
    return "remote";
  }
  return "local";
}

export function gitRefLabel(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes|tags)\//, "");
}

function channel(value: number) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const raw = hex.replace("#", "").trim();
  const n =
    raw.length === 3
      ? raw
          .split("")
          .map((char) => char + char)
          .join("")
      : raw;
  if (n.length < 6 || Number.isNaN(Number.parseInt(n.slice(0, 6), 16))) return 0;
  const r = Number.parseInt(n.slice(0, 2), 16);
  const g = Number.parseInt(n.slice(2, 4), 16);
  const b = Number.parseInt(n.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

const DARK_INK = "#111827";
const LIGHT_INK = "#fff";
const DARK_INK_LUMINANCE = relativeLuminance(DARK_INK);

export function contrastInk(hex: string): typeof LIGHT_INK | typeof DARK_INK {
  const luminance = relativeLuminance(hex);
  const whiteContrast = 1.05 / (luminance + 0.05);
  const darkContrast = (luminance + 0.05) / (DARK_INK_LUMINANCE + 0.05);
  return whiteContrast >= darkContrast ? LIGHT_INK : DARK_INK;
}

export function gitRefChipVars(color: string): CSSProperties {
  return {
    "--git-ref-color": color,
    "--git-ref-ink": contrastInk(color),
  } as CSSProperties;
}
