import { expect, it } from 'vitest';
import { matchGoalCandidate } from './goal-match.js';
import type { Candidate } from './jev-decision.js';

const click = (id: string, label: string): Candidate => ({
  id, label, description: `Click ${label} (axlink)`, tool: 'click', route: 'semantic', args: { pid: 1, window_id: 2, element_index: 3 },
});

it('resolves the one candidate the goal names, ignoring quoting and full-width spacing', () => {
  const candidates = [click('click_1', 'OK'), click('click_2', 'Git Repository Error')];
  expect(matchGoalCandidate('点击「Git Repository Error」这条会话', candidates)?.id).toBe('click_2');
  expect(matchGoalCandidate('press   the   ok   button', candidates)?.id).toBe('click_1');
});

it('leaves ambiguous goals to the judge instead of guessing', () => {
  const candidates = [click('click_1', '更多选项'), click('click_2', '更多选项')];
  expect(matchGoalCandidate('点开更多选项', candidates)).toBeNull();
  expect(matchGoalCandidate('点开不存在的东西', candidates)).toBeNull();
});

it('never resolves a candidate without an executable action', () => {
  const candidates: Candidate[] = [
    { id: 'reobserve', label: '重新观察', description: 'Reobserve the current window' },
    click('click_1', '取消'),
  ];
  expect(matchGoalCandidate('重新观察', candidates)).toBeNull();
  expect(matchGoalCandidate('取消', candidates)?.id).toBe('click_1');
});

it('ignores labels too short to identify a target', () => {
  const candidates = [click('click_1', '库')];
  expect(matchGoalCandidate('点击库', candidates)).toBeNull();
});
