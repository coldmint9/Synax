import type { BundledLanguage, BundledTheme, HighlighterGeneric } from 'shiki'

export const SHIKI_LIGHT: BundledTheme = 'github-light'
export const SHIKI_DARK: BundledTheme = 'github-dark'












const MAX_CACHED_RESULTS = 32
const MAX_CACHED_SOURCE_BYTES = 256 * 1024

interface CachedHighlight {
  html: string
  
  sourceBytes: number
}


const resultCache = new Map<string, CachedHighlight>()
let cachedSourceBytes = 0

function resultCacheKey(language: string, code: string): string {
  
  
  
  return `${language}\u0000${code}`
}

function readCachedResult(key: string): string | null {
  const entry = resultCache.get(key)
  if (!entry) return null
  resultCache.delete(key)
  resultCache.set(key, entry)
  return entry.html
}

function writeCachedResult(key: string, code: string, html: string): void {
  const sourceBytes = code.length * 2
  if (sourceBytes > MAX_CACHED_SOURCE_BYTES) return

  const previous = resultCache.get(key)
  if (previous) {
    resultCache.delete(key)
    cachedSourceBytes -= previous.sourceBytes
  }
  resultCache.set(key, { html, sourceBytes })
  cachedSourceBytes += sourceBytes

  for (const [oldestKey, oldest] of resultCache) {
    if (
      resultCache.size <= MAX_CACHED_RESULTS &&
      cachedSourceBytes <= MAX_CACHED_SOURCE_BYTES
    ) {
      break
    }
    resultCache.delete(oldestKey)
    cachedSourceBytes -= oldest.sourceBytes
  }
}

let highlighterPromise: Promise<HighlighterGeneric<BundledLanguage, BundledTheme>> | null = null

function getHighlighterPromise() {
  if (!highlighterPromise) {
    highlighterPromise = import('shiki').then(({ createHighlighter }) =>
      createHighlighter({
        themes: [SHIKI_LIGHT, SHIKI_DARK],
        langs: [],
      }),
    )
  }
  return highlighterPromise
}

async function highlightUncached(
  code: string,
  language: string,
  cacheKey: string,
): Promise<string> {
  const highlighter = await getHighlighterPromise()
  const lang = language as BundledLanguage
  const loaded = highlighter.getLoadedLanguages()
  if (!loaded.includes(lang)) {
    try {
      await highlighter.loadLanguage(lang)
    } catch {
      
      
      return ''
    }
  }

  const html = highlighter.codeToHtml(code, {
    lang,
    themes: {
      light: SHIKI_LIGHT,
      dark: SHIKI_DARK,
    },
    defaultColor: false,
  })
  if (html) writeCachedResult(cacheKey, code, html)
  return html
}

export function highlightCode(code: string, language: string): Promise<string> {
  const cacheKey = resultCacheKey(language, code)
  const cached = readCachedResult(cacheKey)
  
  
  if (cached !== null) return Promise.resolve(cached)
  return highlightUncached(code, language, cacheKey)
}
