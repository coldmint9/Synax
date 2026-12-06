export interface BackgroundContent {
  title: string;
  gist: string;
  body: string;
  reviewAfter?: string;
}

export type BackgroundChange =
  | { kind: 'create'; content: BackgroundContent }
  | { kind: 'update'; entryId: string; expectedRevision: number; content: BackgroundContent }
  | { kind: 'remove'; entryId: string; expectedRevision: number };

export interface BackgroundMemberSource {
  kind: 'member';
  agentId: string;
  channelId: string;
  seq: number;
  messageId: string;
}

export type BackgroundSource = { kind: 'user' } | BackgroundMemberSource;

export interface BackgroundListItem extends Omit<BackgroundContent, 'body'> {
  id: string;
  projectId: string;
  revision: number;
  updatedAt: string;
  needsReview: boolean;
}

export interface BackgroundEntry extends BackgroundListItem {
  body: string;
  source: BackgroundSource;
  publishedBy: string;
}

export interface BackgroundListOptions {
  query?: string;
  offset?: number;
  limit?: number;
}

export interface BackgroundListResult {
  items: BackgroundListItem[];
  total: number;
}

type BackgroundDecision =
  | { status: 'pending' }
  | { status: 'approved' | 'rejected'; reviewedBy: string; reviewedAt: string };

export type BackgroundProposal = BackgroundDecision & {
  id: string;
  projectId: string;
  change: BackgroundChange;
  source: BackgroundMemberSource;
  requestId: string;
  createdAt: string;
};

export interface BackgroundService {
  list(projectId: string, options?: BackgroundListOptions): Promise<BackgroundListResult>;
  read(projectId: string, id: string): Promise<BackgroundEntry | null>;
  pending(projectId: string): Promise<BackgroundProposal[]>;
  apply(projectId: string, change: BackgroundChange, actor: string): Promise<BackgroundEntry | null>;
  propose(projectId: string, change: BackgroundChange, source: BackgroundMemberSource, requestId: string): Promise<BackgroundProposal>;
  review(projectId: string, id: string, decision: 'approve' | 'reject', actor: string): Promise<BackgroundProposal>;
}

export class BackgroundError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found' | 'conflict' | 'limit' | 'read_only',
    message: string,
  ) {
    super(message);
    this.name = 'BackgroundError';
  }
}
