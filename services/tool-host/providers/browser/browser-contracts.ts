






import type { Page } from "playwright-core";
import type {
  BrowserLauncher,
  ConsoleEntry,
  NetworkEntry,
} from "../../../local-node/modules/agent-runtime/tools/browser/browser-session.js";

export interface BrowserToolSession {
  readonly disposed: boolean;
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
  touch(): void;
}

export interface BrowserProviderDependencies {
  acquire(sessionId: string, headless: boolean): Promise<BrowserToolSession>;
  close(sessionId: string, reason: string): Promise<void>;
  defaultHeadless(): boolean;
}

export interface BrowserProviderOptions {
  
  deps?: Partial<BrowserProviderDependencies>;
  
  launcher?: BrowserLauncher;
}
