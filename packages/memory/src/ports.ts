







export type TokenCounter = (text: string) => number;

export interface Clock {
  now(): string;
}

export interface MemoryLogger {
  warn(message: string): void;
  error(message: string): void;
}

export type MemoryMode = 'off' | 'read' | 'full';

export interface MemoryHostConfig {
  
  rootDir: string;
  mode: MemoryMode;
  
  budgetTokens: number;
  
  itemChars: number;
  maxActivePerProject: number;
  evictTo: number;
  autoExtract: boolean;
}

export const DEFAULT_MEMORY_CONFIG: Omit<MemoryHostConfig, 'rootDir'> = {
  mode: 'off',
  budgetTokens: 600,
  itemChars: 800,
  maxActivePerProject: 1500,
  evictTo: 1200,
  autoExtract: false,
};

export const systemClock: Clock = {
  now: () => new Date().toISOString(),
};

export const silentLogger: MemoryLogger = {
  warn: () => undefined,
  error: () => undefined,
};





export const approximateTokens: TokenCounter = (text: string) => {
  let cjk = 0;
  let ascii = 0;
  for (const char of text) {
    if (/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(char)) cjk += 1;
    else ascii += 1;
  }
  return cjk + Math.ceil(ascii / 4);
};
