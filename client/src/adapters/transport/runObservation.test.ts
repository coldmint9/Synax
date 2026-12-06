import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useApiConnectivityStore } from '../../shared/lib/apiConnectivity'
import { agentRuntimeApi } from './agentRuntime'
import { subscribeObservation } from './realtime'

vi.mock('./realtime', () => ({ subscribeObservation: vi.fn() }))

const subscribe = vi.mocked(subscribeObservation)
const release = vi.fn()
const submit = vi.fn<typeof fetch>()

beforeEach(() => {
  subscribe.mockReturnValue(release)
  submit.mockResolvedValue(new Response(JSON.stringify({ run: { id: 'run-1' }, reused: false }), {
    headers: { 'Content-Type': 'application/json' },
  }))
  useApiConnectivityStore.setState({ apiReachable: 'reachable' })
  vi.stubGlobal('fetch', submit)
})

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it.each(['turn', 'continue'] as const)('submits %s once and observes over the shared transport', async mode => {
  const chunk = vi.fn()
  const pending = (mode === 'turn' ? agentRuntimeApi.streamTurn : agentRuntimeApi.resumeStream)(
    'session-1', { message: 'hello' }, chunk,
  )
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce())

  expect(submit).toHaveBeenCalledExactlyOnceWith('/api/agent-runtime/sessions/session-1/runs', expect.objectContaining({
    method: 'POST',
    body: expect.any(String),
  }))
  const body = submit.mock.calls[0]?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected a JSON run request')
  expect(JSON.parse(body)).toMatchObject({ mode, requestId: expect.any(String), message: 'hello' })

  const [url, notify] = subscribe.mock.calls[0]
  expect(url).toBe('/api/agent-runtime/sessions/session-1/runs/run-1/stream?realtime=1')
  const delta = { type: 'message_delta', delta: 'text' }
  notify({ type: 'open' })
  notify({ type: 'event', event: 'message', data: JSON.stringify(delta), lastEventId: '42' })
  notify({ type: 'event', event: 'message', data: JSON.stringify(delta), lastEventId: '42' })
  notify({ type: 'event', event: 'realtime_gap', data: '{}', lastEventId: '44' })
  notify({ type: 'event', event: 'message', data: JSON.stringify({ ...delta, delta: 'stale' }), lastEventId: '43' })
  notify({ type: 'event', event: 'message', data: '[DONE]', lastEventId: '44' })

  await pending
  expect(chunk).toHaveBeenCalledExactlyOnceWith(delta)
  expect(release).toHaveBeenCalledOnce()
})
