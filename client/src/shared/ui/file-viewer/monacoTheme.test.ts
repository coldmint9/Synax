import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildMonacoTheme,
  isDarkMonacoSurface,
  normalizeMonacoColor,
  resolveMonacoThemePalette,
  withAlpha,
} from "./monacoTheme";

const HEX = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
const TOKEN_HEX = /^[0-9a-f]{6}$/i;

afterEach(() => {
  document.documentElement.className = "";
  vi.restoreAllMocks();
});

describe("monaco color normalization", () => {
  it("accepts the CSS forms used by the theme tokens", () => {
    expect(normalizeMonacoColor("#f5f5f5")).toBe("#f5f5f5");
    expect(normalizeMonacoColor("#abc")).toBe("#aabbcc");
    
    expect(normalizeMonacoColor("rgb(245 245 245 / 1)")).toBe("#f5f5f5");
    expect(normalizeMonacoColor("hsl(0 100% 50%)")).toBe("#ff0000");
    expect(normalizeMonacoColor("not-a-color")).toBeNull();
    expect(normalizeMonacoColor("")).toBeNull();
  });

  it("keeps alpha in the #RRGGBBAA form Monaco parses", () => {
    expect(withAlpha("#296fcb", 0.5)).toBe("#296fcb80");
    expect(withAlpha("#296fcb", 0)).toBe("#296fcb00");
    expect(withAlpha("rgb(41 111 203 / 1)", 1)).toBe("#296fcbff");
  });
});

describe("monaco theme palette", () => {
  function stubComputedStyle(values: Record<string, string>) {
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      getPropertyValue: (name: string) => values[name] ?? "",
    } as CSSStyleDeclaration);
  }

  it("reads the Synax tokens, including a custom accent", () => {
    stubComputedStyle({
      "--synax-code-background": "#101010",
      "--synax-code-foreground": "#eeeeee",
      "--synax-code-token-keyword": "#123456",
      "--theme-accent": "#ff0000",
      "--theme-selection": "#00ff00",
    });

    const { isDark, palette } = resolveMonacoThemePalette();
    expect(isDark).toBe(false);
    expect(palette.background).toBe("#101010");
    expect(palette.foreground).toBe("#eeeeee");
    expect(palette.keyword).toBe("#123456");
    expect(palette.accent).toBe("#ff0000");
    expect(palette.selection).toBe("#00ff00");
    
    expect(palette.border).toBe("#e5e5e5");
  });

  it("uses the dark fallbacks once the root switches to dark", () => {
    document.documentElement.classList.add("dark");
    stubComputedStyle({});

    const { isDark, palette } = resolveMonacoThemePalette();
    expect(isDark).toBe(true);
    expect(palette.background).toBe("#13181f");
    expect(palette.foreground).toBe("#f5f4f0");
    expect(palette.keyword).toBe("#ff7b72");
  });

  it("detects dark mode from the runtime class", () => {
    expect(isDarkMonacoSurface()).toBe(false);
    document.documentElement.classList.add("dark");
    expect(isDarkMonacoSurface()).toBe(true);
  });
});

describe("monaco theme data", () => {
  const { palette } = resolveMonacoThemePalette();

  it("maps the palette onto the editor surface and syntax tokens", () => {
    const theme = buildMonacoTheme(palette, false);

    expect(theme.base).toBe("vs");
    expect(theme.inherit).toBe(true);
    expect(theme.colors["editor.background"]).toBe(palette.background);
    expect(theme.colors["editor.foreground"]).toBe(palette.foreground);
    expect(theme.colors["editorCursor.foreground"]).toBe(palette.accent);
    expect(theme.colors["editor.selectionBackground"]).toBe(palette.selection);
    expect(theme.colors["editorWidget.background"]).toBe(palette.surface);
    expect(theme.colors["editorLineNumber.foreground"]).toBe(palette.lineNumber);
  });

  it("only emits colors Monaco can parse", () => {
    for (const dark of [false, true]) {
      const theme = buildMonacoTheme(palette, dark);
      for (const [id, value] of Object.entries(theme.colors)) {
        expect(value, id).toMatch(HEX);
      }
      for (const rule of theme.rules) {
        expect(rule.foreground, rule.token).toMatch(TOKEN_HEX);
      }
    }
  });

  it("keeps diff bands translucent so syntax stays readable", () => {
    const light = buildMonacoTheme(palette, false);
    const dark = buildMonacoTheme(palette, true);

    for (const theme of [light, dark]) {
      expect(theme.colors["diffEditor.insertedLineBackground"]).toMatch(
        /^#[0-9a-f]{6}[0-9a-f]{2}$/i,
      );
      expect(theme.colors["diffEditor.removedTextBackground"]).toMatch(
        /^#[0-9a-f]{6}[0-9a-f]{2}$/i,
      );
    }
    expect(dark.base).toBe("vs-dark");
  });

  it("maps Shiki token names to Monaco token names", () => {
    const rules = new Map(
      buildMonacoTheme(palette, false).rules.map((rule) => [
        rule.token,
        rule.foreground,
      ]),
    );

    expect(rules.get("keyword")).toBe(palette.keyword.slice(1));
    expect(rules.get("string")).toBe(palette.string.slice(1));
    expect(rules.get("comment")).toBe(palette.comment.slice(1));
    expect(rules.get("function")).toBe(palette.function.slice(1));
    expect(rules.get("type")).toBe(palette.parameter.slice(1));
  });
});
