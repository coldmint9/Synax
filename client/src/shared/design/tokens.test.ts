import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEME_COLOR_KEYS } from '../lib/theme/contract';

const designDirectory = dirname(new URL(import.meta.url).pathname);
const source = readFileSync(resolve(designDirectory, 'tokens.css'), 'utf8');
const lightTheme = source.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1];
const darkTheme = source.match(/\.dark\s*\{([\s\S]*?)\n\}/)?.[1];
const compatibilityBridge = source.match(/:root,\s*\.dark\s*\{([\s\S]*?)\n\}/)?.[1];
const themes = [lightTheme, darkTheme];

const kebab = (value: string) => value.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const themeColorTokens = THEME_COLOR_KEYS.flatMap((key) => [
  `--theme-${kebab(key)}`,
  `--theme-${kebab(key)}-hsl`,
]);
const themeShapeTokens = [
  '--theme-radius-sm',
  '--theme-radius-md',
  '--theme-radius-lg',
  '--theme-control-height',
];
const themeEffectTokens = [
  '--theme-control-shadow',
  '--theme-inset-shadow',
  '--theme-floating-shadow',
  '--theme-surface-shadow',
];
const themeEffectAliases = [
  '--theme-shadow-control',
  '--theme-shadow-inset',
  '--theme-shadow-floating',
];
const themePigmentTokens = ['--theme-shadow-rgb', '--theme-highlight-rgb'];

const compatibilityAliases: Record<string, string> = {
  '--ui-canvas': '--theme-canvas',
  '--ui-panel': '--theme-surface',
  '--ui-panel-soft': '--theme-surface-secondary',
  '--ui-text': '--theme-text',
  '--ui-subtle': '--theme-text-muted',
  '--ui-line': '--theme-border',
  '--ui-line-strong': '--theme-border-strong',
  '--ui-signal': '--theme-accent',
  '--ui-canvas-hsl': '--theme-canvas-hsl',
  '--ui-panel-hsl': '--theme-surface-hsl',
  '--ui-panel-soft-hsl': '--theme-surface-secondary-hsl',
  '--ui-text-hsl': '--theme-text-hsl',
  '--ui-subtle-hsl': '--theme-text-muted-hsl',
  '--ui-line-hsl': '--theme-border-hsl',
  '--ui-line-strong-hsl': '--theme-border-strong-hsl',
  '--ui-signal-hsl': '--theme-accent-hsl',
  '--ui-accent': '--theme-accent',
  '--ui-accent-soft': '--theme-accent-soft',
  '--ui-shadow-control': '--theme-control-shadow',
  '--ui-shadow-inset': '--theme-inset-shadow',
  '--ui-shadow-floating': '--theme-floating-shadow',
  '--ui-tooltip-background': '--theme-tooltip',
  '--ui-tooltip-foreground': '--theme-tooltip-foreground',
  '--background-hsl': '--theme-canvas-hsl',
  '--foreground-hsl': '--theme-text-hsl',
  '--border-hsl': '--theme-border-hsl',
  '--muted-hsl': '--theme-surface-secondary-hsl',
  '--background': '--theme-canvas',
  '--foreground': '--theme-text',
  '--border': '--theme-border',
  '--surface': '--theme-surface',
  '--surface-foreground': '--theme-text',
  '--surface-secondary': '--theme-surface-secondary',
  '--surface-shadow': '--theme-surface-shadow',
  '--overlay': '--theme-surface',
  '--overlay-foreground': '--theme-text',
  '--default': '--theme-surface-secondary',
  '--default-hover': '--theme-border',
  '--default-foreground': '--theme-text',
  '--muted': '--theme-text-muted',
  '--muted-foreground': '--theme-text-muted-hsl',
  '--card': '--theme-surface-hsl',
  '--card-foreground': '--theme-text-hsl',
  '--popover': '--theme-surface-hsl',
  '--popover-foreground': '--theme-text-hsl',
  '--secondary': '--theme-surface-secondary-hsl',
  '--secondary-foreground': '--theme-text-hsl',
  '--input': '--theme-input-hsl',
  '--field-background': '--theme-input',
  '--field-foreground': '--theme-input-foreground',
  '--field-placeholder': '--theme-text-muted',
  '--field-border': '--theme-border',
  '--field-border-hover': '--theme-border-strong',
  '--field-hover': '--theme-surface-secondary',
  '--field-focus': '--theme-surface',
  '--separator': '--theme-border',
  '--segment': '--theme-surface',
  '--segment-foreground': '--theme-text',
  '--scrollbar': '--theme-border-strong',
  '--agent-glass-bg': '--theme-surface',
  '--agent-glass-border': '--theme-border',
  '--agent-glass-shadow': '--theme-shadow-control',
  '--accent-hsl': '--theme-accent-hsl',
  '--accent-foreground-hsl': '--theme-accent-foreground-hsl',
  '--accent': '--theme-accent',
  '--accent-foreground': '--theme-accent-foreground',
  '--primary': '--theme-accent-hsl',
  '--primary-foreground': '--theme-accent-foreground-hsl',
  '--secondary-foreground': '--theme-text-hsl',
  '--success': '--theme-success',
  '--success-foreground': '--theme-tooltip-foreground',
  '--success-hsl': '--theme-success-hsl',
  '--warning': '--theme-warning',
  '--warning-foreground': '--theme-tooltip-foreground',
  '--warning-hsl': '--theme-warning-hsl',
  '--danger': '--theme-danger',
  '--danger-foreground': '--theme-tooltip-foreground',
  '--danger-hsl': '--theme-danger-hsl',
  '--info': '--theme-info',
  '--info-foreground': '--theme-tooltip-foreground',
  '--info-hsl': '--theme-info-hsl',
  '--destructive': '--theme-danger-hsl',
  '--destructive-foreground': '--theme-tooltip-foreground-hsl',
  '--ring': '--theme-focus-hsl',
  '--focus': '--theme-focus',
  '--field-border-focus': '--theme-focus',
  '--radius': '--theme-radius-compat',
  '--radius-lg': '--theme-radius-lg',
  '--radius-md': '--theme-radius-md',
  '--radius-sm': '--theme-radius-sm',
};

function declarations(block: string): Map<string, string> {
  return new Map(
    [...block.matchAll(/^\s*(--[\w-]+)\s*:\s*([^;]+);/gm)].map((match) => [match[1], match[2].trim()]),
  );
}

function hex(theme: string, token: string): string {
  const value = theme.match(new RegExp(`--${token}:\\s*(#[0-9a-f]{6})\\s*;`, 'i'))?.[1];
  expect(value, `${token} must be a solid color`).toBeDefined();
  return value!;
}

function luminance(color: string): number {
  const channels = color.slice(1).match(/../g)!.map((channel) => {
    const value = parseInt(channel, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('app color themes', () => {
  it('declares the complete semantic theme token matrix in both modes', () => {
    const lightDeclarations = declarations(lightTheme!);
    const darkDeclarations = declarations(darkTheme!);

    for (const token of [...themeColorTokens, ...themeEffectTokens, ...themeEffectAliases]) {
      expect(lightDeclarations.has(token), `${token} must be declared in :root`).toBe(true);
      expect(darkDeclarations.has(token), `${token} must be declared in .dark`).toBe(true);
    }
    for (const token of themeShapeTokens) {
      expect(lightDeclarations.has(token), `${token} must be declared in :root`).toBe(true);
    }
    for (const token of themePigmentTokens) {
      expect(lightDeclarations.has(token), `${token} must be declared in :root`).toBe(true);
    }
  });

  it('declares the complete compatibility bridge through --theme-* variables', () => {
    const bridge = declarations(compatibilityBridge!);
    const expectedAliases = new Set(Object.keys(compatibilityAliases));
    const actualAliases = new Set(
      [...bridge.keys()].filter((token) => token.startsWith('--') && !token.startsWith('--theme-')),
    );

    expect(actualAliases).toEqual(expectedAliases);
    for (const [alias, themeToken] of Object.entries(compatibilityAliases)) {
      expect(bridge.get(alias), `${alias} must map through ${themeToken}`).toBe(`var(${themeToken})`);
    }
    expect(bridge.get('--theme-radius-compat')).toBe('10px');
  });

  it('pairs a pure white light theme with the reference dark canvas and sidebar', () => {
    expect(hex(lightTheme!, 'theme-canvas')).toBe('#ffffff');
    expect(hex(lightTheme!, 'theme-surface')).toBe('#ffffff');
    expect(hex(darkTheme!, 'theme-canvas')).toBe('#181818');
    expect(hex(darkTheme!, 'theme-surface')).toBe('#1f1f1f');
  });

  it.each(themes)('keeps primary and secondary text legible on both surfaces', (theme) => {
    expect(theme).toBeDefined();
    for (const surface of ['theme-canvas', 'theme-surface']) {
      expect(contrast(hex(theme!, 'theme-text'), hex(theme!, surface))).toBeGreaterThanOrEqual(12);
      expect(contrast(hex(theme!, 'theme-text-muted'), hex(theme!, surface))).toBeGreaterThanOrEqual(4.5);
    }
  });

});
