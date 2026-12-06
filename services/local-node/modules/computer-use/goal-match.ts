import type { Candidate } from './jev-decision.js';


const MIN_LABEL_LENGTH = 2;


function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/["'“”‘’「」『』]/g, ' ')
    .replace(/[\s\u3000]+/g, ' ')
    .trim()
    .toLowerCase();
}











export function matchGoalCandidate(goal: string, candidates: readonly Candidate[]): Candidate | null {
  const text = normalize(goal);
  if (!text) return null;
  const matches = candidates.filter((candidate) => {
    if (!candidate.tool || !candidate.args) return false;
    const label = candidate.label ? normalize(candidate.label) : '';
    return label.length >= MIN_LABEL_LENGTH && text.includes(label);
  });
  return matches.length === 1 ? matches[0] ?? null : null;
}
