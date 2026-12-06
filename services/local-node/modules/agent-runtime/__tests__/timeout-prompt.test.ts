import { describe, expect, it } from 'vitest';
import type { RegisteredTool } from '../contracts.js';
import { bashTool } from '../tools/bash.js';
import { runTool } from '../tools/run.js';
import { pythonRunTool } from '../tools/python-run.js';
import { fileGenerateTool } from '../tools/file-generate.js';
import {
  DEPENDENCY_ASSESSMENT_MS,
  EXEC_TIMEOUT_MS,
  EXEC_TIMEOUT_WINDOW_TEXT,
  MAX_EXEC_TIMEOUT_MS,
  MIN_EXEC_TIMEOUT_MS,
  resolveExecTimeoutMs,
} from '../tools/command-timeout.js';
import { DEFAULT_TIMEOUT_MS as PYTHON_DEFAULT_TIMEOUT_MS, pythonRunTimeout } from '../python-execution/limits.js';
import {
  DEFAULT_TIMEOUT_MS as GENERATION_DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS as GENERATION_MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS as GENERATION_MIN_TIMEOUT_MS,
  generationTimeout,
} from '../file-generation/limits.js';





function modelPrompt(tool: RegisteredTool): string {
  return [tool.description, tool.progressiveDetails].filter(Boolean).join(' ');
}



function expectClampedWindow(tool: RegisteredTool, base: Record<string, unknown>): void {
  const schema = tool.inputSchema;
  expect(schema).toBeDefined();
  expect(schema!.safeParse({ ...base, timeoutMs: MAX_EXEC_TIMEOUT_MS + 300_000 }).success).toBe(true);
  expect(schema!.safeParse({ ...base, timeoutMs: MIN_EXEC_TIMEOUT_MS - 1 }).success).toBe(true);
  expect(resolveExecTimeoutMs(MAX_EXEC_TIMEOUT_MS + 300_000)).toBe(MAX_EXEC_TIMEOUT_MS);
  expect(resolveExecTimeoutMs(MIN_EXEC_TIMEOUT_MS - 1)).toBe(MIN_EXEC_TIMEOUT_MS);
}

describe('model-facing timeout windows', () => {
  it('interpolates the shared command window instead of repeating numbers', () => {
    expect(EXEC_TIMEOUT_WINDOW_TEXT).toBe(`${MIN_EXEC_TIMEOUT_MS}-${MAX_EXEC_TIMEOUT_MS} ms, default ${EXEC_TIMEOUT_MS}`);
  });

  it('bash advertises the enforced window and the dependency-assessment threshold', () => {
    const prompt = modelPrompt(bashTool);
    expect(prompt).toContain(EXEC_TIMEOUT_WINDOW_TEXT);
    expect(prompt).toContain(`dependency assessment at ${DEPENDENCY_ASSESSMENT_MS / 1000}s`);
    expect(prompt).toContain('clamped to the nearest bound');
    expectClampedWindow(bashTool, { command: 'true' });
    expect(bashTool.inputSchema!.safeParse({ command: 'true', timeoutMs: 900_000 }).success).toBe(true);
  });

  it('run advertises the deadline it applies when timeoutMs is omitted', () => {
    const prompt = modelPrompt(runTool);
    expect(prompt).toContain(EXEC_TIMEOUT_WINDOW_TEXT);
    expectClampedWindow(runTool, { argv: ['true'] });
  });

  it('python.run advertises its own default and clamps to the shared window', () => {
    const prompt = modelPrompt(pythonRunTool);
    expect(prompt).toContain(`timeoutMs defaults to ${PYTHON_DEFAULT_TIMEOUT_MS}`);
    expect(prompt).toContain(`clamped to ${MIN_EXEC_TIMEOUT_MS}\u2013${MAX_EXEC_TIMEOUT_MS}`);
    expectClampedWindow(pythonRunTool, { code: 'print(1)' });
    expect(pythonRunTimeout(MAX_EXEC_TIMEOUT_MS + 300_000)).toBe(MAX_EXEC_TIMEOUT_MS);
    expect(pythonRunTimeout(1)).toBe(MIN_EXEC_TIMEOUT_MS);
  });

  it('file.generate advertises the clamp it applies', () => {
    const prompt = modelPrompt(fileGenerateTool);
    expect(prompt).toContain(`timeoutMs defaults to ${GENERATION_DEFAULT_TIMEOUT_MS}`);
    expect(prompt).toContain(`clamped to ${GENERATION_MIN_TIMEOUT_MS}\u2013${GENERATION_MAX_TIMEOUT_MS}`);
    expect(generationTimeout(undefined)).toBe(GENERATION_DEFAULT_TIMEOUT_MS);
    expect(generationTimeout(1)).toBe(GENERATION_MIN_TIMEOUT_MS);
    expect(generationTimeout(GENERATION_MAX_TIMEOUT_MS + 300_000)).toBe(GENERATION_MAX_TIMEOUT_MS);
  });
});
