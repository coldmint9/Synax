import { AuthenticatedEventSource } from "./authenticatedEventSource";
import { onApiRecovery, useApiConnectivityStore } from "../../shared/lib/apiConnectivity";

type EventHandler = (e: MessageEvent) => void;
type ConnectHandler = () => void;

interface Subscription {
  events?: Partial<Record<string, EventHandler>>;
  onConnect?: ConnectHandler;
}

let es: AuthenticatedEventSource | null = null;
const subscribers = new Set<Subscription>();
let stopRecoveryListener: (() => void) | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

function clearReconnectTimer() {
  if (reconnectTimer !== null) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}



function scheduleReconnect() {
  if (reconnectTimer !== null || subscribers.size === 0) return;
  if (useApiConnectivityStore.getState().isDisconnected()) return;
  const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (subscribers.size > 0) connect();
  }, delay);
}

function connect() {
  if (!stopRecoveryListener) {
    stopRecoveryListener = onApiRecovery(() => resumeRuntimeEventBus());
  }
  if (useApiConnectivityStore.getState().isDisconnected()) return;
  if (es && es.readyState !== AuthenticatedEventSource.CLOSED) return;
  clearReconnectTimer();
  es = new AuthenticatedEventSource("/api/agent-runtime/events/stream");

  es.addEventListener("connected", () => {
    reconnectAttempt = 0;
    for (const sub of subscribers) sub.onConnect?.();
  });

  const eventTypes = [
    "session_changed",
    "session_process_changed",
    "session_step_completed",
    "session_checkpoint_changed",
    "session_input_queue_changed",
    "session_created",
    "session_deleted",
    "session_archived",
    "session_auto_resume",
    "super.snapshot",
    "super.nodes",
    "super.cleared",
  ];

  for (const type of eventTypes) {
    es.addEventListener(type, (e: MessageEvent) => {
      for (const sub of subscribers) sub.events?.[type]?.(e);
    });
  }

  const source = es;
  source.onopen = () => {
    if (es === source) reconnectAttempt = 0;
  };
  source.onerror = () => {
    if (source.readyState === AuthenticatedEventSource.CLOSED && es === source) {
      es = null;
      scheduleReconnect();
    }
  };
}

export function subscribe(sub: Subscription): () => void {
  subscribers.add(sub);
  if (subscribers.size === 1) connect();
  return () => {
    subscribers.delete(sub);
    if (subscribers.size === 0) {
      es?.close();
      es = null;
      clearReconnectTimer();
      reconnectAttempt = 0;
      stopRecoveryListener?.();
      stopRecoveryListener = null;
    }
  };
}


export function resumeRuntimeEventBus(): void {
  if (subscribers.size > 0) connect();
}

export type { Subscription };
