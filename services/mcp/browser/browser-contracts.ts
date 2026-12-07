import type { Page } from "playwright-core";
import type {
  ConsoleEntry,
  NetworkEntry,
} from "./browser-session.js";

export interface BrowserToolSession {
  readonly consoleBuffer: {
    readonly items: readonly ConsoleEntry[];
    readonly length: number;
  };
  readonly networkBuffer: {
    readonly items: readonly NetworkEntry[];
    readonly length: number;
  };
  
  ensureLaunched(): Promise<unknown>;
  resolvePage(options?: {
    newTab?: boolean;
    pageSeq?: number;
  }): Promise<{ seq: number; page: Page }>;
  tabs(): Array<{ seq: number; url: string; active: boolean }>;
  describeTabs(): string;
  closeTab(pageSeq: number): Promise<void>;
  dispose(reason: string): Promise<void>;
}

export interface BrowserCallContext {
  signal: AbortSignal;
  emitProgress(update: { message?: string; data?: unknown }): void;
}
