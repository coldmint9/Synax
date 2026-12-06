








export interface ContextContributionInput {
  projectId: string;
  sessionId: string;
  text: string;
  
  focusText?: string;
  budgetTokens: number;
  question: 'prompt' | 'retrieval';
  
  subjectId?: string;
}

export interface ContextSection {
  id: string;
  label: string;
  content: string;
  tokens: number;
  ids: string[];
}

export interface ContextContribution {
  content: string;
  includedIds: string[];
  tokens: number;
  
  sections?: ContextSection[];
}

export interface ContextContributor {
  id: string;
  contribute(input: ContextContributionInput): Promise<ContextContribution | null>;
}

const contributors: ContextContributor[] = [];

export function registerContextContributor(contributor: ContextContributor): void {
  if (contributors.some((existing) => existing.id === contributor.id)) return;
  contributors.push(contributor);
}

export function listContextContributors(): readonly ContextContributor[] {
  return contributors;
}


export function unregisterContextContributor(id: string): void {
  const index = contributors.findIndex((existing) => existing.id === id);
  if (index >= 0) contributors.splice(index, 1);
}


export function clearContextContributors(): void {
  contributors.length = 0;
}





export async function collectContextContributions(
  input: ContextContributionInput,
): Promise<ContextContribution[]> {
  if (!contributors.length) return [];
  const settled = await Promise.allSettled(
    contributors.map((contributor) => contributor.contribute(input)),
  );
  return settled
    .filter(
      (result): result is PromiseFulfilledResult<ContextContribution | null> =>
        result.status === 'fulfilled',
    )
    .map((result) => result.value)
    .filter((value): value is ContextContribution => value !== null && value.content.length > 0);
}
