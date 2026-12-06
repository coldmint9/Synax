import { randomUUID } from 'node:crypto';
import { runtimeClient, decode } from './sidecar/runtime-repository.js';

export interface RuntimeFileVersion { kind: 'file' | 'symlink'; hash: string; mode: number; size: number; blobId: string }
export interface RuntimeGitBoundary { root: string; path: string; head: string | null; unverified?: boolean }
export interface RuntimeFileChange { root: string; path: string; before: RuntimeFileVersion | null; after: RuntimeFileVersion | null; git?: RuntimeGitBoundary }
export interface RuntimeFileConflict { root: string; path: string; reason: string }
export const FILE_EXCLUSIONS = 'Only recorded agent writes are restored. Manual changes, committed files and untracked command effects are preserved.';

export async function fileCommand<T>(sessionId: string, operation: string, payload: unknown, requestId=randomUUID() as string): Promise<T> {
  return decode<T>(await runtimeClient().historyCommand({sessionId,requestId,operation,payload}));
}



export async function pendingRuntimeFiles(): Promise<{items:Array<{id:string;sessionId:string;ownerPid:number}>;restores:Array<{sessionId:string;requestId:string;state:string}>}> {
  return decode(await runtimeClient().historyCommandGlobal({sessionId:'__files__',requestId:randomUUID(),operation:'file_pending',payload:{}}));
}
