import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../infrastructure/runtime/logger.js';

export function memorySwitchConfigPath(dataRoot: string): string {
  return path.join(dataRoot, 'config', 'global-config.json');
}

function parseMemoryEnabled(text: string): boolean {
  const settings: unknown = JSON.parse(text);
  if (settings && typeof settings === 'object' && 'memoryEnabled' in settings
    && typeof settings.memoryEnabled === 'boolean') return settings.memoryEnabled;
  return true;
}

function memorySwitchFallback(configPath: string, error: unknown): boolean {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
    logger.warn(`global config at ${configPath} is unreadable; local memory keeps its default (on): ${String(error)}`);
  }
  return true;
}

export function readMemoryEnabled(configPath: string): boolean {
  try {
    return parseMemoryEnabled(readFileSync(configPath, 'utf8'));
  } catch (error) {
    return memorySwitchFallback(configPath, error);
  }
}

export async function readMemoryEnabledAsync(configPath: string): Promise<boolean> {
  try {
    return parseMemoryEnabled(await readFile(configPath, 'utf8'));
  } catch (error) {
    return memorySwitchFallback(configPath, error);
  }
}
