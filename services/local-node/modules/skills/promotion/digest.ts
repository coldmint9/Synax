import { createHash } from 'node:crypto';
import type { RunDigest } from './contracts.js';





export const MIN_FINGERPRINT_STEPS = 2;
export const MAX_FINGERPRINT_STEPS = 12;


export function toolSequenceOf(toolIds: readonly string[]): string[] {
  const tools: string[] = [];
  for (const value of toolIds) {
    const tool = String(value ?? '').trim();
    if (!tool) continue;
    if (tools[tools.length - 1] === tool) continue;
    tools.push(tool);
    if (tools.length >= MAX_FINGERPRINT_STEPS) break;
  }
  return tools;
}


export function fingerprintOf(tools: readonly string[]): string {
  return createHash('sha256').update(tools.join('\u0000')).digest('hex').slice(0, 16);
}

export function buildRunDigest(input: {
  sessionId: string;
  runId: string;
  projectId: string;
  createdAt: string;
  toolIds: readonly string[];
  clean: boolean;
}): RunDigest | null {
  const tools = toolSequenceOf(input.toolIds);
  if (tools.length < MIN_FINGERPRINT_STEPS) return null;
  return {
    schema: 1,
    sessionId: input.sessionId,
    runId: input.runId,
    projectId: input.projectId,
    createdAt: input.createdAt,
    tools,
    clean: input.clean,
    fingerprint: fingerprintOf(tools),
  };
}
