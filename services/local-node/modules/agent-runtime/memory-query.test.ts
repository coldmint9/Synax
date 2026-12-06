import { describe, expect, it } from 'vitest';
import {
  CONTRIBUTION_QUERY_HISTORY_CHARS,
  buildContributionQuery,
} from './memory-query.js';

describe('contribution query', () => {
  it('keeps the current request first', () => {
    expect(buildContributionQuery('继续', [])).toBe('继续');
  });

  it('widens a bare follow-up with the newest earlier requests', () => {
    const query = buildContributionQuery('还是不触发', [
      { role: 'user', content: '本地记忆为什么没注入' },
      { role: 'assistant', content: '我查一下注入链路' },
      { role: 'user', content: '补丁锚点定位 revision 重复写入' },
    ]);
    expect(query.split('\n')).toEqual([
      '还是不触发',
      '补丁锚点定位 revision 重复写入',
      '本地记忆为什么没注入',
    ]);
  });

  it('does not repeat the current request when it is already persisted', () => {
    const query = buildContributionQuery('继续', [
      { role: 'user', content: '修复 ' + 'x'.repeat(10) },
      { role: 'user', content: '  继续  ' },
    ]);
    expect(query.split('\n')).toEqual(['继续', '修复 ' + 'x'.repeat(10)]);
  });

  it('skips injected system prompts', () => {
    const query = buildContributionQuery('继续', [
      { role: 'user', content: '上一轮请求' },
      { role: 'user', content: '<system>运行时状态</system>', metadata: { source: 'system_injection' } },
    ]);
    expect(query).toBe('继续\n上一轮请求');
  });

  it('bounds how much history each request contributes', () => {
    const query = buildContributionQuery('继续', [
      { role: 'user', content: 'y'.repeat(CONTRIBUTION_QUERY_HISTORY_CHARS + 50) },
    ]);
    const [current, history] = query.split('\n');
    expect(current).toBe('继续');
    expect(history).toHaveLength(CONTRIBUTION_QUERY_HISTORY_CHARS);
    expect(history.endsWith('y')).toBe(true);
  });

  it('keeps only the configured number of earlier requests', () => {
    const query = buildContributionQuery('继续', [
      { role: 'user', content: '请求一' },
      { role: 'user', content: '请求二' },
      { role: 'user', content: '请求三' },
    ]);
    expect(query.split('\n')).toEqual(['继续', '请求三', '请求二']);
  });
});
