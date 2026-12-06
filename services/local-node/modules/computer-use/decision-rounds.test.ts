import { expect, it, vi } from 'vitest';
import { runDecisionRounds, ABSTAIN_CANDIDATE_ID, REOBSERVE_CANDIDATE_ID, type DecisionRoundsInput } from './decision-rounds.js';
import type { Candidate, JevDecision } from './jev-decision.js';

const click = (id: string, label: string): Candidate => ({
  id, label, description: `Click ${label} (axlink)`, tool: 'click', route: 'semantic', args: { pid: 1, window_id: 2, element_index: 3 },
});
const stop = (): Candidate[] => [
  { id: REOBSERVE_CANDIDATE_ID, description: 'Reobserve the current window' },
  { id: ABSTAIN_CANDIDATE_ID, description: 'Stop without taking an action' },
];

function fixture(options: { decisions?: JevDecision[]; goal?: string; maxRounds?: number; candidates?: Candidate[] } = {}) {
  const decisions = options.decisions ?? [{ selectedId: 'click_1', confidence: 0.9 }];
  let calls = 0;
  const decide = vi.fn(async (): Promise<JevDecision> => decisions[Math.min(calls++, decisions.length - 1)] ?? { selectedId: ABSTAIN_CANDIDATE_ID, confidence: 1 });
  const observe = vi.fn(async (round: number) => `observation-${round}`);
  const input: DecisionRoundsInput<string> = {
    goal: options.goal ?? 'press the confirmation control',
    maxRounds: options.maxRounds ?? 2,
    observe,
    candidatesFor: () => options.candidates ?? [click('click_1', 'OK'), ...stop()],
    decide,
  };
  return { input, observe, decide };
}

it('turns a reobserve decision into a real observation and decides again', async () => {
  const { input, observe, decide } = fixture({
    decisions: [{ selectedId: REOBSERVE_CANDIDATE_ID, confidence: 0.4 }, { selectedId: 'click_1', confidence: 0.9 }],
  });
  const outcome = await runDecisionRounds(input);
  expect(observe).toHaveBeenCalledTimes(2);
  expect(decide).toHaveBeenCalledTimes(2);
  expect(outcome).toMatchObject({ kind: 'action', decidedBy: 'jev', rounds: 2 });
  if (outcome.kind === 'action') expect(outcome.observation).toBe('observation-2');
});

it('reports exhaustion instead of stalling when the judge keeps asking to reobserve', async () => {
  const { input, observe } = fixture({ maxRounds: 3, decisions: [{ selectedId: REOBSERVE_CANDIDATE_ID, confidence: 0.2 }] });
  expect(await runDecisionRounds(input)).toEqual({ kind: 'exhausted', rounds: 3 });
  expect(observe).toHaveBeenCalledTimes(3);
});

it('stops immediately on abstain without taking another observation', async () => {
  const { input, observe } = fixture({ decisions: [{ selectedId: ABSTAIN_CANDIDATE_ID, confidence: 0.95 }] });
  expect(await runDecisionRounds(input)).toEqual({ kind: 'abstained', rounds: 1 });
  expect(observe).toHaveBeenCalledTimes(1);
});

it('acts on an unambiguous goal without consulting the judge at all', async () => {
  const { input, decide } = fixture({ goal: '点击 OK', decisions: [{ selectedId: REOBSERVE_CANDIDATE_ID, confidence: 0.1 }] });
  expect(await runDecisionRounds(input)).toMatchObject({ kind: 'action', decidedBy: 'goal_match', rounds: 1 });
  expect(decide).not.toHaveBeenCalled();
});

it('refuses a budget that cannot hold one observation', async () => {
  const { input } = fixture({ maxRounds: 0 });
  await expect(runDecisionRounds(input)).rejects.toThrow(/observation budget/);
});
