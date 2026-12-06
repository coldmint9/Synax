import type { AgentGoalTiming, AgentRun, AgentRunStep, AgentRuntimeMessage, AgentSession, ContextUsageSnapshot, PermissionDecision, RuntimeEvent, ToolCallRecord } from './agentRuntime'
import type { LlmRetryState, SessionLiveEvent } from './sessionLive'

export interface RuntimeChunk {
  firstTokenTiming?: import("../../../../packages/runtime-protocol/first-token-timing").FirstTokenTiming;
  realtimeSequence?: number;
  execution?: import("./agentRuntime").ToolExecutionProgress;
  type: string
  
  fromStart?: boolean
  run?: AgentRun
  runId?: string
  stepId?: string
  retry?: LlmRetryState
  delta?: string
  outputTokens?: number
  thinkingTokens?: number
  step?: AgentRunStep
  contextUsage?: ContextUsageSnapshot
  goalTiming?: AgentGoalTiming | null
  queueRevision?: number
  toolCall?: ToolCallRecord
  message?: AgentRuntimeMessage
  permission?: PermissionDecision
  event?: RuntimeEvent
}
export interface RuntimeStreamRecord {
  sequence: number
  
  previousSequence?: number
  ephemeral?: boolean
  sessionId: string
  runId: string
  chunk: RuntimeChunk
  state: Pick<AgentSession, 'status' | 'activeRunId' | 'pendingResumeToken' | 'blockedReason' | 'updatedAt'>
}
export interface RuntimeSnapshot {
  session: AgentSession
  run: AgentRun | null
  cursor: number
  liveChunks: RuntimeChunk[]
  completedStepIds: string[]
  queuedInputs?: unknown[]
  queueRevision?: number
  forceInjectItemId?: string | null
}


export interface RuntimeSnapshotEvent {
  type: 'runtime_snapshot'
  sessionId: string
  session: AgentSession
  run?: AgentRun | null
  cursor: number
  liveChunks: RuntimeChunk[]
  completedStepIds: string[]
}


const LOCAL_CHUNK_TYPES = new Set([
  'execution_status',
  'message_delta',
  'thought_delta',
  'tool_call',
  'tool_result',
  'step_started',
  'retry_status',
  'input_queue_changed',
  'message',
  'input_injected',
  'event',
  'permission_requested',
])


export interface RuntimeProjectionCheckpoint {
  cursor: number
  stepId: string | null
  completedSteps: string[]
  stateKey: string
}

export class RuntimeStreamProjector {
  private cursor = 0
  private stepId: string | null = null
  private completedSteps = new Set<string>()
  
  private seenSteps = new Set<string>()
  private stateKey = ''

  checkpoint(): RuntimeProjectionCheckpoint {
    return { cursor: this.cursor, stepId: this.stepId, completedSteps: [...this.completedSteps], stateKey: this.stateKey }
  }

  restore(checkpoint: RuntimeProjectionCheckpoint): void {
    this.cursor = checkpoint.cursor
    this.stepId = checkpoint.stepId
    this.completedSteps = new Set(checkpoint.completedSteps)
    this.seenSteps = new Set([...checkpoint.completedSteps, ...(checkpoint.stepId ? [checkpoint.stepId] : [])])
    this.stateKey = checkpoint.stateKey
  }

  



  seedCompletedSteps(stepIds: readonly string[]): void {
    if (this.cursor !== 0) return
    for (const id of stepIds) { this.completedSteps.add(id); this.seenSteps.add(id) }
  }

  snapshot(value: RuntimeSnapshot): SessionLiveEvent[] {
    this.cursor = value.cursor
    this.stepId = null
    this.completedSteps = new Set(value.completedStepIds)
    this.seenSteps = new Set(value.completedStepIds)
    this.stateKey = this.key(value.session)
    for (const chunk of value.liveChunks) {
      if (chunk.type === 'step_started' && chunk.step) this.seenSteps.add(chunk.step.id)
      if (chunk.type === 'step_started' && chunk.step && !this.completedSteps.has(chunk.step.id))
        this.stepId = chunk.step.id
    }
    const output: SessionLiveEvent[] = [{
      type: 'runtime_snapshot',
      sessionId: value.session.id,
      session: value.session,
      ...(value.run ? { run: value.run } : {}),
      cursor: value.cursor,
      liveChunks: value.liveChunks,
      completedStepIds: value.completedStepIds,
    }]
    
    if (value.queuedInputs !== undefined)
      output.push({ type: 'input_queue_changed', sessionId: value.session.id, queueRevision: value.queueRevision ?? 0 })
    if (value.session.sessionMetadata?.goalTiming !== undefined)
      output.push({ type: 'goal_timing_changed', sessionId: value.session.id, timing: value.session.sessionMetadata.goalTiming })
    return output
  }

  record(value: RuntimeStreamRecord): SessionLiveEvent[] {
    if (!value.ephemeral) {
      if (value.sequence <= this.cursor) return []
      this.cursor = value.sequence
    }
    const key = this.key(value.state)
    const terminal = !['running', 'queued', 'waiting_permission', 'waiting_input'].includes(value.state.status)
    const reset = terminal && this.stepId !== null
    const stateChanged = key !== this.stateKey
    const refresh = stateChanged || !LOCAL_CHUNK_TYPES.has(value.chunk.type)
    const output: SessionLiveEvent[] = value.chunk.type === 'input_queue_changed'
      ? [{ type: 'input_queue_changed', sessionId: value.sessionId, queueRevision: value.chunk.queueRevision ?? 0 }]
      : []
    if (!value.ephemeral && value.chunk.goalTiming !== undefined)
      output.push({ type: 'goal_timing_changed', sessionId: value.sessionId, timing: value.chunk.goalTiming })
    if (stateChanged || refresh || reset) {
      const run = value.chunk.run
      const usage = value.state.activeRunId === value.runId || (terminal && run?.id === value.runId)
        ? value.chunk.contextUsage : undefined
      const patch = usage ? { ...value.state, sessionMetadata: { contextUsage: usage } } : value.state
      output.push({ type: 'runtime_state', sessionId: value.sessionId, patch, reset, refresh,
        ...(run?.sessionId === value.sessionId && run.id === value.runId ? { run } : {}) })
      this.stateKey = key
    }
    if (reset) this.stepId = null
    
    if (value.state.activeRunId && value.state.activeRunId !== value.runId) return output
    const { message, permission, event } = value.chunk
    if (message?.sessionId === value.sessionId && (!message.runId || message.runId === value.runId))
      output.push({ type: 'message', message })
    if (permission?.sessionId === value.sessionId && permission.runId === value.runId)
      output.push({ type: 'permission_updated', permission })
    if (value.chunk.type === 'event' && event?.sessionId === value.sessionId)
      output.push({ type: 'event', event })
    if (terminal || value.state.activeRunId !== value.runId) return output
    if (value.chunk.type === 'execution_status' && value.chunk.execution)
      output.push({ type: 'execution_status', sessionId: value.sessionId, runId: value.runId, execution: value.chunk.execution })
    return [...output, ...this.live(value.chunk)]
  }

  private key(state: Partial<AgentSession>): string {
    return JSON.stringify([state.status, state.activeRunId, state.pendingResumeToken, state.blockedReason])
  }

  private live(chunk: RuntimeChunk): SessionLiveEvent[] {
    if (chunk.type === 'step_started' && chunk.step) {
      if (this.completedSteps.has(chunk.step.id)) return []
      this.stepId = chunk.step.id
      
      const fromStart = !this.seenSteps.has(chunk.step.id)
      this.seenSteps.add(chunk.step.id)
      return [{ type: 'step_started', stepId: chunk.step.id, stepIndex: chunk.step.index, step: chunk.step, ...(fromStart ? { fromStart: true } : {}) }]
    }
    
    
    
    if ((chunk.type === 'tool_call' || chunk.type === 'tool_result') && chunk.toolCall) {
      return [{ type: chunk.type, stepId: chunk.stepId ?? this.stepId ?? '', toolCall: chunk.toolCall }]
    }
    if (!chunk.stepId || chunk.stepId !== this.stepId) return []
    if (chunk.type === 'retry_status' && chunk.retry) {
      return [{ type: 'retry_status', stepId: chunk.stepId, retry: chunk.retry }]
    }
    if ((chunk.type === 'message_delta' || chunk.type === 'thought_delta') && chunk.delta !== undefined) {
      const outputTokens = chunk.outputTokens
      return [{
        type: chunk.type,
        stepId: chunk.stepId,
        delta: chunk.delta,
        ...(chunk.type === 'message_delta' && typeof outputTokens === 'number' && Number.isSafeInteger(outputTokens) && outputTokens >= 0 ? { outputTokens } : {}),
        ...(chunk.type === 'thought_delta' && typeof chunk.thinkingTokens === 'number' && Number.isSafeInteger(chunk.thinkingTokens) && chunk.thinkingTokens >= 0 ? { thinkingTokens: chunk.thinkingTokens } : {}),
      }]
    }
    return []
  }
}
