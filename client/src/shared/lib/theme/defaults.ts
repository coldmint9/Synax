import type {
  NormalizedTheme,
  ThemeColorTokens,
  ThemeEffectTokens,
  ThemeShapeTokens,
} from "./contract";


const lightColors: ThemeColorTokens = {
  canvas: "#ffffff",
  surface: "#ffffff",
  surfaceSecondary: "rgb(245 245 245 / 1)",
  text: "#242932",
  textMuted: "#626a76",
  textSubtle: "#8f96a1",
  border: "#e5e5e5",
  borderStrong: "#cfcfcf",
  accent: "#296fcb",
  accentForeground: "#ffffff",
  accentSoft: "#e3ecf8",
  success: "#00a240",
  warning: "#e25507",
  danger: "#e02e2a",
  info: "#0169cc",
  input: "#ffffff",
  inputForeground: "#242932",
  selection: "#d0dff4",
  focus: "#20579e",
  tooltip: "#272c34",
  tooltipForeground: "#ffffff",
};

const darkColors: ThemeColorTokens = {
  canvas: "#181818",
  surface: "#1f1f1f",
  surfaceSecondary: "#262626",
  text: "#f5f4f0",
  textMuted: "#c9c7c0",
  textSubtle: "#a5a39c",
  border: "#2d323b",
  borderStrong: "#4c535e",
  accent: "#296fcb",
  accentForeground: "#ffffff",
  accentSoft: "#15263f",
  success: "hsl(104.04 43.43% 50.78%)",
  warning: "hsl(27 100% 64%)",
  danger: "#ef6375",
  info: "#66b4ff",
  input: "#1f1f1f",
  inputForeground: "#f5f4f0",
  selection: "#193459",
  focus: "#296fcb",
  tooltip: "#f7f8fa",
  tooltipForeground: "#181818",
};

const shape: ThemeShapeTokens = {
  radiusSm: "6px",
  radiusMd: "8px",
  radiusLg: "10px",
  controlHeight: "32px",
};

const lightEffects: ThemeEffectTokens = {
  controlShadow:
    "0 1px 2px rgb(26 34 48 / .04), inset 0 1px rgb(255 255 255 / .7)",
  insetShadow: "inset 0 1px 2px rgb(26 34 48 / .04)",
  floatingShadow:
    "0 8px 24px rgb(26 34 48 / .08), 0 1px 3px rgb(26 34 48 / .045)",
};

const darkEffects: ThemeEffectTokens = {
  controlShadow:
    "0 1px 2px rgb(0 0 0 / .14), inset 0 1px rgb(255 255 255 / .035)",
  insetShadow: "inset 0 1px 2px rgb(0 0 0 / .14)",
  floatingShadow:
    "0 10px 28px rgb(0 0 0 / .20), 0 1px 3px rgb(0 0 0 / .14)",
};


export const DEFAULT_THEME: NormalizedTheme = {
  version: 1,
  id: "synax-default",
  name: "Synax Default",
  colors: {
    light: lightColors,
    dark: darkColors,
  },
  shape,
  effects: {
    ...lightEffects,
    light: lightEffects,
    dark: darkEffects,
  },
};
