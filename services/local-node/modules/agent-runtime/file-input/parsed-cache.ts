






export interface CachedParsedText {
  text: string;
  warnings?: string[];
  parserId: string;
}

const MAX_ENTRIES = 4;
const MAX_CHARACTERS = 40_000_000;
const entries = new Map<string, CachedParsedText>();
let characters = 0;

export function parsedTextKey(sha256: string, filename: string): string {
  return `${sha256}\u0000${filename}`;
}

export function cachedParsedText(key: string): CachedParsedText | undefined {
  const value = entries.get(key);
  if (!value) return undefined;
  
  entries.delete(key);
  entries.set(key, value);
  return value;
}

export function cacheParsedText(
  key: string,
  value: CachedParsedText,
): void {
  const existing = entries.get(key);
  if (existing) {
    entries.delete(key);
    characters -= existing.text.length;
  }
  if (!value.text || value.text.length > MAX_CHARACTERS) return;
  entries.set(key, value);
  characters += value.text.length;
  while (entries.size > MAX_ENTRIES || characters > MAX_CHARACTERS) {
    const oldest = entries.keys().next();
    if (oldest.done) break;
    const evicted = entries.get(oldest.value);
    entries.delete(oldest.value);
    if (evicted) characters -= evicted.text.length;
  }
}

export function clearParsedTextCache(): void {
  entries.clear();
  characters = 0;
}
