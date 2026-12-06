











import { flowThreadStatusActive, flowThreadStatusNeedsYou } from "../../../../../packages/contracts/flow";
import type { FlowThread, FlowThreadStatus } from "./flow-types";






export type FlowDisplayState = "run" | "queued" | "wait" | "blocked" | "paused" | "stopped" | "done";


export type FlowThreadBucket = "need" | "run" | "done";

export interface FlowThreadState {
  
  active: boolean;
  
  needsYou: boolean;
  display: FlowDisplayState;
  bucket: FlowThreadBucket;
}


function row(status: FlowThreadStatus, display: FlowDisplayState, bucket: FlowThreadBucket): FlowThreadState {
  return {
    active: flowThreadStatusActive(status),
    needsYou: flowThreadStatusNeedsYou(status),
    display,
    bucket,
  };
}







const STATES: Record<FlowThreadStatus, FlowThreadState> = {
  running: row("running", "run", "run"),
  queued: row("queued", "queued", "run"),
  waiting: row("waiting", "wait", "need"),
  blocked: row("blocked", "blocked", "need"),
  paused: row("paused", "paused", "run"),
  completed: row("completed", "done", "done"),
  failed: row("failed", "stopped", "done"),
  stopped: row("stopped", "stopped", "done"),
};





const LIVE: FlowThreadState = { active: true, needsYou: false, display: "run", bucket: "run" };

export function flowThreadState(status: FlowThreadStatus | undefined): FlowThreadState {
  if (!status || !Object.prototype.hasOwnProperty.call(STATES, status)) return LIVE;
  return STATES[status];
}

export function flowDisplayState(status: FlowThreadStatus | undefined): FlowDisplayState {
  return flowThreadState(status).display;
}

export function flowThreadActive(thread: Pick<FlowThread, "status">): boolean {
  return flowThreadState(thread.status).active;
}

export function flowThreadNeedsYou(thread: Pick<FlowThread, "status">): boolean {
  return flowThreadState(thread.status).needsYou;
}








export function flowThreadAutoWakeable(
  status: FlowThreadStatus | undefined,
  hasLiveBackgroundTasks: boolean,
): boolean {
  return status === "completed" && hasLiveBackgroundTasks;
}

export function flowThreadBucket(thread: Pick<FlowThread, "status">): FlowThreadBucket {
  return flowThreadState(thread.status).bucket;
}


export type FlowThreadMode = "chat" | "goal" | "super";


export function flowThreadMode(thread: Pick<FlowThread, "mode"> | null | undefined): FlowThreadMode {
  const mode = thread?.mode;
  return mode === "goal" || mode === "super" ? mode : "chat";
}


export interface FlowThreadCounts {
  
  active: number;
  
  needsYou: number;
  
  running: number;
  
  ended: number;
  
  completed: number;
}

export function flowThreadCounts(threads: Iterable<Pick<FlowThread, "status">>): FlowThreadCounts {
  const counts: FlowThreadCounts = { active: 0, needsYou: 0, running: 0, ended: 0, completed: 0 };
  for (const thread of threads) {
    const state = flowThreadState(thread.status);
    if (state.active) counts.active += 1;
    if (state.needsYou) counts.needsYou += 1;
    if (state.bucket === "run") counts.running += 1;
    if (state.bucket === "done") counts.ended += 1;
    if (thread.status === "completed") counts.completed += 1;
  }
  return counts;
}


export interface FlowMemberLoad {
  
  active: number;
  
  needsYou: number;
  
  running: number;
  
  focus?: FlowThread;
}







function emptyLoad(): FlowMemberLoad {
  return { active: 0, needsYou: 0, running: 0 };
}

function countActiveThread(load: FlowMemberLoad, thread: FlowThread, needsYou: boolean) {
  load.active += 1;
  if (needsYou) load.needsYou += 1;
  if (thread.status === "running") load.running += 1;
  load.focus = focusOf(load.focus, thread, needsYou);
}

export function flowMemberLoads(threads: Iterable<FlowThread>): Record<string, FlowMemberLoad> {
  const loads: Record<string, FlowMemberLoad> = {};
  for (const thread of threads) {
    const state = flowThreadState(thread.status);
    if (state.active) countActiveThread(loads[thread.ownerAgentId] ??= emptyLoad(), thread, state.needsYou);
  }
  return loads;
}

export function flowMemberLoad(threads: Iterable<FlowThread>, agentId: string): FlowMemberLoad {
  const load = emptyLoad();
  for (const thread of threads) {
    if (thread.ownerAgentId !== agentId) continue;
    const state = flowThreadState(thread.status);
    if (state.active) countActiveThread(load, thread, state.needsYou);
  }
  return load;
}

function focusOf(current: FlowThread | undefined, next: FlowThread, nextNeedsYou: boolean): FlowThread {
  if (!current) return next;
  if (flowThreadNeedsYou(current) !== nextNeedsYou) return nextNeedsYou ? next : current;
  return next.updatedAt > current.updatedAt ? next : current;
}
