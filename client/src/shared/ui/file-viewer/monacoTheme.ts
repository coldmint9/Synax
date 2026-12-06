import { parseSafeCssColor } from "../../lib/theme/schema";








export interface MonacoThemePalette {
  background: string;
  foreground: string;
  lineNumber: string;
  comment: string;
  keyword: string;
  string: string;
  stringExpression: string;
  constant: string;
  function: string;
  parameter: string;
  punctuation: string;
  link: string;
  selection: string;
  accent: string;
  accentSoft: string;
  surface: string;
  surfaceSecondary: string;
  border: string;
  borderStrong: string;
  textMuted: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
  diffAdded: string;
  diffRemoved: string;
  diffChanged: string;
  diffMeta: string;
}

export const MONACO_THEME_NAMES = {
  light: "synax-light",
  dark: "synax-dark",
} as const;


const LIGHT_PALETTE: MonacoThemePalette = {
  background: "#ffffff",
  foreground: "#1f2328",
  lineNumber: "#8c959f",
  comment: "#6e7781",
  keyword: "#cf222e",
  string: "#0a3069",
  stringExpression: "#116329",
  constant: "#0550ae",
  function: "#8250df",
  parameter: "#953800",
  punctuation: "#57606a",
  link: "#0969da",
  selection: "#d0dff4",
  accent: "#296fcb",
  accentSoft: "#e3ecf8",
  surface: "#ffffff",
  surfaceSecondary: "#f5f5f5",
  border: "#e5e5e5",
  borderStrong: "#cfcfcf",
  textMuted: "#626a76",
  success: "#00a240",
  warning: "#e25507",
  danger: "#e02e2a",
  info: "#0169cc",
  diffAdded: "#1a7f37",
  diffRemoved: "#cf222e",
  diffChanged: "#0969da",
  diffMeta: "#8c959f",
};

const DARK_PALETTE: MonacoThemePalette = {
  background: "#13181f",
  foreground: "#f5f4f0",
  lineNumber: "#6e7681",
  comment: "#8b949e",
  keyword: "#ff7b72",
  string: "#a5d6ff",
  stringExpression: "#7ee787",
  constant: "#79c0ff",
  function: "#d2a8ff",
  parameter: "#ffa657",
  punctuation: "#c9d1d9",
  link: "#58a6ff",
  selection: "#193459",
  accent: "#296fcb",
  accentSoft: "#15263f",
  surface: "#171b23",
  surfaceSecondary: "#272c34",
  border: "#2d323b",
  borderStrong: "#4c535e",
  textMuted: "#c9c7c0",
  success: "#68b84b",
  warning: "#ff9a47",
  danger: "#ef6375",
  info: "#66b4ff",
  diffAdded: "#3fb950",
  diffRemoved: "#f85149",
  diffChanged: "#79c0ff",
  diffMeta: "#6e7681",
};

const PALETTE_VARIABLES: Record<keyof MonacoThemePalette, string> = {
  background: "--synax-code-background",
  foreground: "--synax-code-foreground",
  lineNumber: "--synax-code-line-number",
  comment: "--synax-code-token-comment",
  keyword: "--synax-code-token-keyword",
  string: "--synax-code-token-string",
  stringExpression: "--synax-code-token-string-expression",
  constant: "--synax-code-token-constant",
  function: "--synax-code-token-function",
  parameter: "--synax-code-token-parameter",
  punctuation: "--synax-code-token-punctuation",
  link: "--synax-code-token-link",
  selection: "--theme-selection",
  accent: "--theme-accent",
  accentSoft: "--theme-accent-soft",
  surface: "--theme-surface",
  surfaceSecondary: "--theme-surface-secondary",
  border: "--theme-border",
  borderStrong: "--theme-border-strong",
  textMuted: "--theme-text-muted",
  success: "--theme-success",
  warning: "--theme-warning",
  danger: "--theme-danger",
  info: "--theme-info",
  diffAdded: "--diff-add-accent",
  diffRemoved: "--diff-del-accent",
  diffChanged: "--diff-hunk-fg",
  diffMeta: "--diff-meta-fg",
};

export interface MonacoThemeRule {
  token: string;
  foreground?: string;
  fontStyle?: string;
}

export interface MonacoThemeData {
  base: "vs" | "vs-dark";
  inherit: boolean;
  colors: Record<string, string>;
  rules: MonacoThemeRule[];
}


export function normalizeMonacoColor(value: string): string | null {
  const parsed = parseSafeCssColor(value);
  if (!parsed) return null;
  const channels = parsed.rgb
    .map((channel) =>
      Math.round(Math.min(Math.max(channel, 0), 1) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
  const alpha = Math.round(Math.min(Math.max(parsed.alpha, 0), 1) * 255);
  return alpha >= 255 ? `#${channels}` : `#${channels}${alpha.toString(16).padStart(2, "0")}`;
}


export function withAlpha(color: string, alpha: number): string {
  const parsed = parseSafeCssColor(color);
  if (!parsed) return color;
  const channels = parsed.rgb
    .map((channel) =>
      Math.round(Math.min(Math.max(channel, 0), 1) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
  const level = Math.round(Math.min(Math.max(alpha, 0), 1) * 255);
  return `#${channels}${level.toString(16).padStart(2, "0")}`;
}

const TRANSPARENT = "#00000000";


function tokenColor(color: string): string {
  return (normalizeMonacoColor(color) ?? "#000000").slice(1, 7);
}

function isDarkDocument(): boolean {
  const root = document.documentElement;
  return (
    root.classList.contains("dark") ||
    root.dataset.theme === "dark" ||
    root.getAttribute("data-color-scheme") === "dark"
  );
}





export function isDarkMonacoSurface(scope?: HTMLElement): boolean {
  if (typeof document === "undefined") return false;
  if (isDarkDocument()) return true;
  const color = getComputedStyle(scope ?? document.documentElement)
    .getPropertyValue("--theme-text")
    .trim();
  const parsed = parseSafeCssColor(color);
  if (!parsed) return false;
  const [red, green, blue] = parsed.rgb;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.62;
}

export function resolveMonacoThemePalette(scope?: HTMLElement): {
  isDark: boolean;
  palette: MonacoThemePalette;
} {
  const isDark = isDarkMonacoSurface(scope);
  const fallback = isDark ? DARK_PALETTE : LIGHT_PALETTE;
  if (typeof document === "undefined") return { isDark, palette: { ...fallback } };

  const style = getComputedStyle(scope ?? document.documentElement);
  const palette = {} as MonacoThemePalette;
  for (const key of Object.keys(PALETTE_VARIABLES) as (keyof MonacoThemePalette)[]) {
    palette[key] =
      normalizeMonacoColor(style.getPropertyValue(PALETTE_VARIABLES[key]).trim()) ??
      fallback[key];
  }
  return { isDark, palette };
}






export function buildMonacoTheme(
  palette: MonacoThemePalette,
  isDark: boolean,
): MonacoThemeData {
  const lineHighlight = withAlpha(palette.surfaceSecondary, isDark ? 0.55 : 0.6);
  const diffLine = isDark ? 0.18 : 0.14;
  const diffText = isDark ? 0.26 : 0.22;

  return {
    base: isDark ? "vs-dark" : "vs",
    inherit: true,
    colors: {
      "editor.background": palette.background,
      "editor.foreground": palette.foreground,
      "editorLineNumber.foreground": palette.lineNumber,
      "editorLineNumber.activeForeground": palette.foreground,
      "editorLineNumber.dimmedForeground": withAlpha(palette.textMuted, 0.7),
      "editorGutter.background": palette.background,
      "editorCursor.foreground": palette.accent,
      "editorCursor.background": palette.background,
      "editor.selectionBackground": palette.selection,
      "editor.inactiveSelectionBackground": withAlpha(palette.selection, 0.7),
      "editor.selectionHighlightBackground": withAlpha(palette.selection, 0.6),
      "editor.selectionHighlightBorder": withAlpha(palette.accent, 0.45),
      "editor.lineHighlightBackground": lineHighlight,
      "editor.lineHighlightBorder": TRANSPARENT,
      "editor.rangeHighlightBackground": withAlpha(palette.accent, 0.1),
      "editor.rangeHighlightBorder": withAlpha(palette.accent, 0.3),
      "editor.hoverHighlightBackground": withAlpha(palette.accent, 0.1),
      "editorIndentGuide.background1": palette.border,
      "editorIndentGuide.activeBackground1": palette.borderStrong,
      "editorBracketMatch.background": withAlpha(palette.accent, 0.14),
      "editorBracketMatch.border": withAlpha(palette.accent, 0.5),
      "editor.findMatchBackground": withAlpha(palette.accent, 0.3),
      "editor.findMatchHighlightBackground": withAlpha(palette.accent, 0.16),
      "editor.findRangeHighlightBackground": withAlpha(palette.accent, 0.08),
      "editorWidget.background": palette.surface,
      "editorWidget.border": palette.border,
      "editorWidget.foreground": palette.foreground,
      "editorHoverWidget.background": palette.surface,
      "editorHoverWidget.border": palette.border,
      "editorHoverWidget.foreground": palette.foreground,
      "editorSuggestWidget.background": palette.surface,
      "editorSuggestWidget.border": palette.border,
      "editorSuggestWidget.foreground": palette.foreground,
      "editorSuggestWidget.selectedBackground": palette.accentSoft,
      "editorSuggestWidget.highlightForeground": palette.accent,
      "editorLink.activeForeground": palette.info,
      "editorError.foreground": palette.danger,
      "editorWarning.foreground": palette.warning,
      "editorInfo.foreground": palette.info,
      "editorOverviewRuler.border": TRANSPARENT,
      "editorOverviewRuler.findMatchForeground": palette.accent,
      "editorOverviewRuler.errorForeground": palette.danger,
      "editorOverviewRuler.warningForeground": palette.warning,
      "editorOverviewRuler.infoForeground": palette.info,
      "diffEditor.border": palette.border,
      "diffEditor.diagonalFill": withAlpha(palette.border, 0.4),
      "diffEditor.insertedLineBackground": withAlpha(palette.diffAdded, diffLine),
      "diffEditor.removedLineBackground": withAlpha(palette.diffRemoved, diffLine),
      "diffEditor.insertedTextBackground": withAlpha(palette.diffAdded, diffText),
      "diffEditor.removedTextBackground": withAlpha(palette.diffRemoved, diffText),
      "diffEditor.insertedTextBorder": withAlpha(palette.diffAdded, 0.55),
      "diffEditor.removedTextBorder": withAlpha(palette.diffRemoved, 0.55),
      "diffEditorGutter.insertedLineBackground": withAlpha(palette.diffAdded, 0.22),
      "diffEditorGutter.removedLineBackground": withAlpha(palette.diffRemoved, 0.22),
      "diffEditorOverview.insertedForeground": palette.diffAdded,
      "diffEditorOverview.removedForeground": palette.diffRemoved,
      "diffEditor.unchangedRegionBackground": palette.surfaceSecondary,
      "diffEditor.unchangedRegionForeground": palette.textMuted,
      "scrollbarSlider.background": withAlpha(palette.borderStrong, 0.6),
      "scrollbarSlider.hoverBackground": withAlpha(palette.borderStrong, 0.8),
      "scrollbarSlider.activeBackground": palette.accent,
    },
    rules: [
      { token: "comment", foreground: tokenColor(palette.comment), fontStyle: "italic" },
      { token: "keyword", foreground: tokenColor(palette.keyword) },
      { token: "keyword.control", foreground: tokenColor(palette.keyword) },
      { token: "storage", foreground: tokenColor(palette.keyword) },
      { token: "storage.type", foreground: tokenColor(palette.keyword) },
      { token: "string", foreground: tokenColor(palette.string) },
      { token: "string.escape", foreground: tokenColor(palette.stringExpression) },
      { token: "string.regexp", foreground: tokenColor(palette.stringExpression) },
      { token: "regexp", foreground: tokenColor(palette.stringExpression) },
      { token: "number", foreground: tokenColor(palette.constant) },
      { token: "constant", foreground: tokenColor(palette.constant) },
      { token: "constant.numeric", foreground: tokenColor(palette.constant) },
      { token: "type", foreground: tokenColor(palette.parameter) },
      { token: "type.identifier", foreground: tokenColor(palette.parameter) },
      { token: "class", foreground: tokenColor(palette.parameter) },
      { token: "interface", foreground: tokenColor(palette.parameter) },
      { token: "enum", foreground: tokenColor(palette.parameter) },
      { token: "namespace", foreground: tokenColor(palette.function) },
      { token: "typeParameter", foreground: tokenColor(palette.parameter) },
      { token: "function", foreground: tokenColor(palette.function) },
      { token: "function.call", foreground: tokenColor(palette.function) },
      { token: "method", foreground: tokenColor(palette.function) },
      { token: "parameter", foreground: tokenColor(palette.parameter) },
      { token: "tag", foreground: tokenColor(palette.stringExpression) },
      { token: "metatag", foreground: tokenColor(palette.keyword) },
      { token: "annotation", foreground: tokenColor(palette.function) },
      { token: "attribute.name", foreground: tokenColor(palette.constant) },
      { token: "attribute.value", foreground: tokenColor(palette.string) },
      { token: "delimiter", foreground: tokenColor(palette.punctuation) },
      { token: "delimiter.bracket", foreground: tokenColor(palette.punctuation) },
      { token: "operator", foreground: tokenColor(palette.punctuation) },
      { token: "link", foreground: tokenColor(palette.link) },
    ],
  };
}
