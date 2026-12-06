import type { ConversationGitSnapshot } from "./contracts.js";


export interface ConversationGitWorker {
  hasLocalWorker(objectId: string): boolean;
  start(sessionId: string, objectId: string, replaceMissing?: boolean): Promise<ConversationGitSnapshot>;
  wait(sessionId: string, snapshot: ConversationGitSnapshot, signal?: AbortSignal): Promise<ConversationGitSnapshot>;
  pause(sessionId: string, objectId: string): Promise<ConversationGitSnapshot>;
  resume(sessionId: string, objectId: string, instructions?: string): Promise<ConversationGitSnapshot>;
  cancel(sessionId: string, objectId: string): Promise<ConversationGitSnapshot>;
}


export interface MergeWorkerRunPort {
  submit(input: {
    sessionId: string;
    message: string;
    requestId: string;
    mode: "turn" | "continue";
  }): Promise<void>;
  waitForIdle(sessionId: string): Promise<void>;
  reconcileFence(sessionId: string): Promise<void>;
  interrupt(sessionId: string, reason: string): Promise<void>;
}
