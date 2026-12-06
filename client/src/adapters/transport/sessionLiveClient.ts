import { sessionLiveStream, type SessionLiveEvent } from './sessionLive'
import type { RunRealtimeCheckpoint } from './runRealtime'
import { useRuntimeConnectionStore } from '../../shared/state/runtimeConnectionStore'

type LiveHandler = (event: SessionLiveEvent) => void
interface LiveConnection { handlers: Set<LiveHandler>; close: () => void; generation: number; live: boolean }









const MAX_RETAINED = 5

const connections = new Map<string, LiveConnection>()
const viewedAt = new Map<string, number>()
let clock = 0
let activeSessionId: string | null = null
let activeRelease: (() => void) | null = null

function markViewed(sessionId: string): void {
  viewedAt.set(sessionId, ++clock)
}

function setIdle(sessionId: string): void {
  useRuntimeConnectionStore.getState().set(sessionId, 'idle')
}


function closeConnection(sessionId: string, state: 'idle' | 'closed' = 'idle'): void {
  const connection = connections.get(sessionId)
  if (!connection) return
  connections.delete(sessionId)
  viewedAt.delete(sessionId)
  ++connection.generation
  connection.live = false
  connection.handlers.clear()
  connection.close()
  if (activeSessionId === sessionId) {
    activeSessionId = null
    activeRelease = null
  }
  useRuntimeConnectionStore.getState().set(sessionId, state)
}


function evictBeyondBound(): void {
  while (connections.size > MAX_RETAINED) {
    let victim: string | null = null
    let oldest = Number.POSITIVE_INFINITY
    for (const sessionId of connections.keys()) {
      if (sessionId === activeSessionId) continue
      const viewed = viewedAt.get(sessionId) ?? 0
      if (viewed < oldest) {
        oldest = viewed
        victim = sessionId
      }
    }
    if (!victim) return
    closeConnection(victim)
  }
}

function connect(sessionId: string, connection: LiveConnection, resume?: RunRealtimeCheckpoint): void {
  if (connection.live) return
  connection.close()
  const generation = ++connection.generation
  connection.live = true
  connection.close = sessionLiveStream(sessionId, event => {
    if (connection.generation !== generation) return
    for (const handler of connection.handlers) {
      try { handler(event) }
      catch (error) { console.error('Session observer failed', error) }
    }
  }, () => {
    if (connection.generation !== generation || connections.get(sessionId) !== connection) return
    connection.live = false
    connections.delete(sessionId)
    viewedAt.delete(sessionId)
    if (activeSessionId === sessionId) { activeSessionId = null; activeRelease = null }
    useRuntimeConnectionStore.getState().set(sessionId, 'closed')
  }, resume)
}

function subscribeSessionLive(sessionId: string, handler: LiveHandler, resume?: RunRealtimeCheckpoint): () => void {
  let connection = connections.get(sessionId)
  
  
  
  if (resume && connection?.live) return sessionLiveStream(sessionId, handler, undefined, resume)
  if (!connection) {
    connection = { handlers: new Set(), close: () => {}, generation: 0, live: false }
    connections.set(sessionId, connection)
  }
  connection.handlers.add(handler)
  
  
  connect(sessionId, connection, resume)
  return () => {
    connection!.handlers.delete(handler)
    if (connection!.handlers.size === 0) {
      ++connection!.generation
      connection!.live = false
      connection!.close()
      if (connections.get(sessionId) === connection) {
        connections.delete(sessionId)
        viewedAt.delete(sessionId)
        setIdle(sessionId)
      }
    }
  }
}
export function addSessionLiveListener(sessionId: string, handler: LiveHandler, options?: { replaySnapshot?: boolean }): () => void {
  markViewed(sessionId)
  
  
  
  if (options?.replaySnapshot && connections.get(sessionId)?.live)
    return sessionLiveStream(sessionId, handler);
  const release = subscribeSessionLive(sessionId, handler)
  evictBeyondBound()
  return release
}
export function ensureSessionLiveSubscription(sessionId: string, handler: LiveHandler, resume?: RunRealtimeCheckpoint): void {
  if (activeSessionId === sessionId && activeRelease) return
  markViewed(sessionId)
  releaseSessionLiveSubscription()
  activeSessionId = sessionId
  activeRelease = subscribeSessionLive(sessionId, handler, resume)
  evictBeyondBound()
}
export function releaseSessionLiveSubscription(): void {
  activeRelease?.(); activeRelease = null; activeSessionId = null
}


export function retainedSessionLiveCount(): number {
  return connections.size
}








export function retireSessionLiveSubscription(sessionId: string): void {
  if (sessionId === activeSessionId) return
  closeConnection(sessionId)
}
