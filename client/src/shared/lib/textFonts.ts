











const INTERFACE_FAMILIES = ['"Inter Variable"', '"Noto Sans SC Variable"'] as const;
const INTERFACE_WEIGHT = 450;
const SAMPLE_SIZE = "1em";


let warmedText = "";

function fontSet(): FontFaceSet | undefined {
  if (typeof document === "undefined") return undefined;
  return document.fonts ?? undefined;
}

export function warmTextFonts(text: string): void {
  const fonts = fontSet();
  if (!fonts || !text) return;
  const delta = text.startsWith(warmedText)
    ? text.slice(warmedText.length)
    : text;
  warmedText = text;
  if (!delta.trim()) return;
  for (const family of INTERFACE_FAMILIES) {
    try {
      const load = fonts.load(`${INTERFACE_WEIGHT} ${SAMPLE_SIZE} ${family}`, delta);
      if (load && typeof load.catch === "function") load.catch(() => undefined);
    } catch {
      
    }
  }
}


export function resetWarmedTextFonts(): void {
  warmedText = "";
}
