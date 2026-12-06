import { beforeEach, describe, expect, it, vi } from 'vitest'

const shiki = vi.hoisted(() => ({
  loaded: new Set<string>(),
  getLoadedLanguages: vi.fn<() => string[]>(),
  loadLanguage: vi.fn<(language: string) => Promise<void>>(),
  codeToHtml: vi.fn<(code: string, options: { lang: string }) => string>(),
}))

vi.mock('shiki', () => ({
  createHighlighter: async () => ({
    getLoadedLanguages: shiki.getLoadedLanguages,
    loadLanguage: shiki.loadLanguage,
    codeToHtml: shiki.codeToHtml,
  }),
}))

import { highlightCode } from '../shiki-highlighter'

beforeEach(() => {
  shiki.loaded = new Set(['ts'])
  shiki.getLoadedLanguages.mockReset()
  shiki.getLoadedLanguages.mockImplementation(() => [...shiki.loaded])
  shiki.loadLanguage.mockReset()
  shiki.loadLanguage.mockImplementation(async (language) => {
    shiki.loaded.add(language)
  })
  shiki.codeToHtml.mockReset()
  shiki.codeToHtml.mockImplementation(
    (code, options) => `<pre data-lang="${options.lang}">${code}</pre>`,
  )
})

describe('highlightCode result cache', () => {
  it('paints a repeated fence from the cache', async () => {
    const code = 'const answer: number = 42 // cached'
    const first = await highlightCode(code, 'ts')
    const second = await highlightCode(code, 'ts')

    expect(second).toBe(first)
    expect(shiki.codeToHtml).toHaveBeenCalledTimes(1)
  })

  it('never serves the previous HTML after the source changes', async () => {
    const first = await highlightCode('const value = 1', 'ts')
    const second = await highlightCode('const value = 2', 'ts')

    expect(second).not.toBe(first)
    expect(await highlightCode('const value = 1', 'ts')).toBe(first)
    expect(shiki.codeToHtml).toHaveBeenCalledTimes(2)
  })

  it('does not cache a failed language load', async () => {
    shiki.loaded.clear()
    shiki.loadLanguage.mockRejectedValueOnce(new Error('unknown language'))

    await expect(highlightCode('x', 'not-a-language')).resolves.toBe('')
    expect(shiki.codeToHtml).not.toHaveBeenCalled()

    await expect(highlightCode('x', 'not-a-language')).resolves.toContain('x')
    expect(shiki.codeToHtml).toHaveBeenCalledTimes(1)
  })

  it('evicts the least recently used result once the count bound is reached', async () => {
    for (let index = 0; index < 40; index += 1) {
      await highlightCode(`const r${index} = ${index}`, 'ts')
    }
    const calls = shiki.codeToHtml.mock.calls.length

    
    await highlightCode('const r8 = 8', 'ts')
    expect(shiki.codeToHtml).toHaveBeenCalledTimes(calls)

    await highlightCode('const fresh = 1', 'ts')
    await highlightCode('const r8 = 8', 'ts')
    expect(shiki.codeToHtml).toHaveBeenCalledTimes(calls + 1)

    await highlightCode('const r9 = 9', 'ts')
    expect(shiki.codeToHtml).toHaveBeenCalledTimes(calls + 2)
  })

  it('keeps the retained source under the byte budget', async () => {
    const source = (index: number) => `/* ${index} */${'x'.repeat(20_000)}`
    for (let index = 0; index < 8; index += 1) {
      await highlightCode(source(index), 'ts')
    }
    const calls = shiki.codeToHtml.mock.calls.length

    
    
    await highlightCode(source(0), 'ts')
    expect(shiki.codeToHtml).toHaveBeenCalledTimes(calls + 1)
  })

  it('does not keep a fence larger than the whole budget', async () => {
    const huge = `/* huge */${'x'.repeat(150_000)}`

    await highlightCode(huge, 'ts')
    await highlightCode(huge, 'ts')

    expect(shiki.codeToHtml).toHaveBeenCalledTimes(2)
  })
})
