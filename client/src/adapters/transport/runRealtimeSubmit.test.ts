import { afterEach, expect, it, vi } from 'vitest'
import { agentRuntimeApi } from './agentRuntime'
import { subscribeObservation } from './realtime'

vi.mock('./realtime', () => ({ subscribeObservation: vi.fn() }))

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('uses the run realtime channel for the legacy streamTurn adapter too', async () => {
  const subscribe = vi.mocked(subscribeObservation)
  const release = vi.fn()
  subscribe.mockReturnValue(release)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
    JSON.stringify({ run: { id: 'run-1' }, reused: false }),
    { headers: { 'Content-Type': 'application/json' } },
  )))
  const received = vi.fn()
  const pending = agentRuntimeApi.streamTurn('session-1', { message: 'hello' }, received)
  await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce())

  const [url, notify] = subscribe.mock.calls[0]
  expect(url).toBe('/api/agent-runtime/sessions/session-1/runs/run-1/stream?realtime=1')
  const chunk = { type: 'message_delta', delta: 'hello' }
  notify({ type: 'open' })
  notify({
    type: 'event',
    event: 'message',
    data: JSON.stringify({ sequence: 1, sessionId: 'session-1', runId: 'run-1', chunk }),
    lastEventId: '1',
  })
  notify({ type: 'event', event: 'message', data: '[DONE]', lastEventId: '1' })

  await pending
  expect(received).toHaveBeenCalledExactlyOnceWith(chunk)
  expect(release).toHaveBeenCalledOnce()
})
