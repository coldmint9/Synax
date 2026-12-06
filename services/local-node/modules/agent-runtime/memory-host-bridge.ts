import type {
  MemoryWriteCandidate,
  MemoryWriteResult,
} from '../../../../packages/memory/src/contracts.js';











export type MemoryHostWriter = (
  candidate: MemoryWriteCandidate,
) => MemoryWriteResult | Promise<MemoryWriteResult>;

export type MemoryDistillTrigger = (sessionId: string, runId: string) => void;


export type MemoryRegistrationSync = () => Promise<void> | void;

const UNAVAILABLE: MemoryWriteResult = {
  status: 'rejected',
  reason: 'unavailable',
};

let writer: MemoryHostWriter | null = null;
let distillTrigger: MemoryDistillTrigger | null = null;
let registrationSync: MemoryRegistrationSync | null = null;

export function setMemoryHostWriter(next: MemoryHostWriter | null): void {
  writer = next;
}

export function setMemoryDistillTrigger(next: MemoryDistillTrigger | null): void {
  distillTrigger = next;
}

export function setMemoryRegistrationSync(next: MemoryRegistrationSync | null): void {
  registrationSync = next;
}







export async function syncMemoryRegistration(): Promise<void> {
  if (!registrationSync) return;
  try {
    await registrationSync();
  } catch {
    
  }
}


export function memoryHostWritable(): boolean {
  return writer !== null;
}

export async function writeMemoryThroughHost(
  candidate: MemoryWriteCandidate,
): Promise<MemoryWriteResult> {
  if (!writer) return UNAVAILABLE;
  try {
    return await writer(candidate);
  } catch {
    
    return UNAVAILABLE;
  }
}

export function triggerMemoryDistill(sessionId: string, runId: string): void {
  try {
    distillTrigger?.(sessionId, runId);
  } catch {
  }
}


export function resetMemoryHostBridge(): void {
  writer = null;
  distillTrigger = null;
}
