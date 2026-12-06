import { highlightCode, languageForPath, unwrapCodeHtml } from "../../shared/lib/file-code-highlight";











const MAX_ENTRIES = 24;

const MAX_CHARS = 16_000;

const cache = new Map<string, string>();

function cacheKey(path: string, code: string): string {
  
  return `${languageForPath(path)}\u0000${code}`;
}


export function cachedReadHighlight(path: string, code: string): string | null {
  const hit = cache.get(cacheKey(path, code));
  if (!hit) return null;
  
  cache.delete(cacheKey(path, code));
  cache.set(cacheKey(path, code), hit);
  return hit;
}








export async function highlightReadBody(
  path: string,
  code: string,
): Promise<string | null> {
  if (!code || code.length > MAX_CHARS) return null;
  if (languageForPath(path) === "text") return null;
  const cached = cachedReadHighlight(path, code);
  if (cached) return cached;
  const html = unwrapCodeHtml(await highlightCode(code, path));
  if (!html) return null;
  const key = cacheKey(path, code);
  cache.set(key, html);
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  return html;
}
