import { JevInvalidDecisionError, type Candidate, type JevDecision } from './jev-decision.js';
import { matchGoalCandidate } from './goal-match.js';


export const REOBSERVE_CANDIDATE_ID = 'reobserve';

export const ABSTAIN_CANDIDATE_ID = 'abstain';


export type ActionCandidate = Candidate & {
  tool: NonNullable<Candidate['tool']>;
  args: Record<string, unknown>;
};

export type DecisionDecidedBy = 'goal_match' | 'jev';

export type DecisionRoundsOutcome<Observation> =
  | { kind: 'action'; candidate: ActionCandidate; decidedBy: DecisionDecidedBy; confidence: number; rounds: number; observation: Observation }
  | { kind: 'abstained'; rounds: number }
  | { kind: 'exhausted'; rounds: number };

export interface DecisionRoundsInput<Observation> {
  goal: string;
  
  maxRounds: number;
  observe(round: number): Promise<Observation>;
  candidatesFor(observation: Observation): readonly Candidate[];
  decide(input: { round: number; observation: Observation; candidates: readonly Candidate[] }): Promise<JevDecision>;
}










export async function runDecisionRounds<Observation>(
  input: DecisionRoundsInput<Observation>,
): Promise<DecisionRoundsOutcome<Observation>> {
  if (!Number.isInteger(input.maxRounds) || input.maxRounds < 1) throw new Error('Decision rounds need a positive observation budget');
  let rounds = 0;
  while (rounds < input.maxRounds) {
    rounds += 1;
    const observation = await input.observe(rounds);
    const candidates = input.candidatesFor(observation);
    const matched = matchGoalCandidate(input.goal, candidates);
    if (matched) {
      const { tool, args } = matched;
      if (tool && args) return { kind: 'action', candidate: { ...matched, tool, args }, decidedBy: 'goal_match', confidence: 1, rounds, observation };
    }
    const decision = await input.decide({ round: rounds, observation, candidates });
    const chosen = candidates.find(candidate => candidate.id === decision.selectedId);
    if (!chosen) throw new JevInvalidDecisionError('Jev selected an unknown candidate');
    const { tool, args } = chosen;
    if (tool && args) return { kind: 'action', candidate: { ...chosen, tool, args }, decidedBy: 'jev', confidence: decision.confidence, rounds, observation };
    if (chosen.id !== REOBSERVE_CANDIDATE_ID) return { kind: 'abstained', rounds };
  }
  return { kind: 'exhausted', rounds };
}
