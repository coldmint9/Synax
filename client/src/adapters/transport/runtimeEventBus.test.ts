import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => {
  class FakeSource {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSED = 2
    static instances: FakeSource[] = []
    readyState = 0
    onerror: ((event: Event) => void) | null = null
    onopen: ((event: Event) => void) | null = null
    listeners = new Map<string, (event: MessageEvent) => void>()
    constructor(readonly url: string) { FakeSource.instances.push(this) }
    addEventListener(type: string, listener: (event: MessageEvent) => void) { this.listeners.set(type, listener) }
    close() { this.readyState = FakeSource.CLOSED }
    open() { this.readyState = FakeSource.OPEN; this.onopen?.(new Event('open')); this.listeners.get('connected')?.(new MessageEvent('connected')) }
    fail() { this.readyState = FakeSource.CLOSED; this.onerror?.(new Event('error')) }
  }
  return { FakeSource }
})
vi.mock('./authenticatedEventSource', () => ({ AuthenticatedEventSource: mock.FakeSource }))

import { subscribe } from './runtimeEventBus'
import { useApiConnectivityStore } from '../../shared/lib/apiConnectivity'

const sources = mock.FakeSource.instances
const latest = () => sources[sources.length - 1]

beforeEach(() => {
  vi.useFakeTimers()
  sources.length = 0
  useApiConnectivityStore.setState({ browserOnline: true, apiReachable: 'reachable' })
})
afterEach(() => { vi.useRealTimers() })

it('reconnects a closed stream with exponential backoff while subscribed', () => {
  const stop = subscribe({})
  expect(sources).toHaveLength(1)
  latest().fail()
  vi.advanceTimersByTime(999); expect(sources).toHaveLength(1)
  vi.advanceTimersByTime(1); expect(sources).toHaveLength(2)
  latest().fail()
  vi.advanceTimersByTime(1_999); expect(sources).toHaveLength(2)
  vi.advanceTimersByTime(1); expect(sources).toHaveLength(3)
  stop()
})

it('resets the backoff after a successful connection', () => {
  const stop = subscribe({})
  latest().fail(); vi.advanceTimersByTime(1_000)
  latest().fail(); vi.advanceTimersByTime(2_000)
  expect(sources).toHaveLength(3)
  latest().open()
  latest().fail()
  vi.advanceTimersByTime(1_000); expect(sources).toHaveLength(4)
  stop()
})

it('stops reconnecting after the last subscriber leaves', () => {
  const stop = subscribe({})
  latest().fail()
  stop()
  vi.advanceTimersByTime(60_000)
  expect(sources).toHaveLength(1)
})

it('waits for API recovery instead of retrying while the API is unreachable', () => {
  const stop = subscribe({})
  useApiConnectivityStore.setState({ apiReachable: 'unreachable' })
  latest().fail()
  vi.advanceTimersByTime(60_000)
  expect(sources).toHaveLength(1)
  stop()
})
