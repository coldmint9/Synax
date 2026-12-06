import * as matchers from '@testing-library/jest-dom/matchers'
import { cleanup } from '@testing-library/react'
import { Storage as BrowserStorage } from 'happy-dom'
import { afterEach, expect, vi } from 'vitest'

if (typeof window !== 'undefined') {

for (const method of ['focus', 'blur', 'scrollIntoView'] as const) {
  const orig = HTMLElement.prototype[method]
  delete (HTMLElement.prototype as any)[method]
  Object.defineProperty(HTMLElement.prototype, method, {
    configurable: true,
    enumerable: false,
    writable: true,
    value: orig ?? vi.fn(),
  })
}



const browserStorageInstances: Storage[] = []
for (const key of ['localStorage', 'sessionStorage'] as const) {
  const storage = window[key] ?? new BrowserStorage()
  browserStorageInstances.push(storage)
  Object.defineProperty(globalThis, key, { configurable: true, value: storage })
  Object.defineProperty(window, key, { configurable: true, value: storage })
}


const nativeFetch = globalThis.fetch.bind(globalThis)
const fixtureOnlyFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (/^(data|blob):/.test(url)) return nativeFetch(input, init)
  throw new Error(`Unmocked network request in frontend test: ${url}. Mock fetch or the API client explicitly.`)
}
globalThis.fetch = fixtureOnlyFetch
window.fetch = fixtureOnlyFetch




if (typeof (Response.prototype as { bytes?: unknown }).bytes !== 'function') {
  Object.defineProperty(Response.prototype, 'bytes', {
    configurable: true,
    writable: true,
    value(this: Response): Promise<Uint8Array> {
      return this.arrayBuffer().then((buffer) => new Uint8Array(buffer))
    },
  })
}

expect.extend(matchers)

afterEach(() => {
  cleanup()
  for (const storage of browserStorageInstances) storage.clear()
})

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }),
})


if (!Element.prototype.getAnimations) {
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] })
}


if (typeof globalThis.IntersectionObserver === 'undefined') {
  class StubIntersectionObserver {
    readonly root = null
    readonly rootMargin = '0px'
    readonly thresholds = [0]
    private readonly callback: IntersectionObserverCallback
    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback
    }
    observe(target: Element) {
      const entry = {
        isIntersecting: true,
        target,
        intersectionRatio: 1,
        time: 0,
      } as IntersectionObserverEntry
      this.callback([entry], this as unknown as IntersectionObserver)
    }
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    writable: true,
    value:
      (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver ??
      StubIntersectionObserver,
  })
}
}
