import type { TurnReference } from "../../../adapters/transport/agentRuntime";
import { createScopedDraftState } from "../../media/scopedDraftState";
import type { SynaxPermissionTier } from "../synaxSessionTypes";
import type { QuickActionAttachment } from "../../quick-actions/quickActions";

export const MAX_COMPOSER_REFERENCES = 20;

export const sessionComposerText = createScopedDraftState<string>();
export const sessionComposerReferences =
  createScopedDraftState<TurnReference[]>();
export const sessionComposerSkills = createScopedDraftState<string[]>();
export const sessionComposerQuickAction = createScopedDraftState<QuickActionAttachment | null>();
export const sessionComposerSubmitting = createScopedDraftState<boolean>();
export const sessionComposerEditing = createScopedDraftState<boolean>();
export const sessionComposerChangingMode = createScopedDraftState<boolean>();
export const sessionComposerError = createScopedDraftState<string | null>();
export const sessionComposerPermissionTier =
  createScopedDraftState<SynaxPermissionTier>();

export function composerDraftScope(projectId: string, sessionId: string) {
  return JSON.stringify([projectId, sessionId]);
}

export type AttachReferenceResult = "added" | "duplicate" | "limit";








export function attachComposerReference(
  projectId: string,
  sessionId: string,
  reference: TurnReference,
): AttachReferenceResult {
  let result: AttachReferenceResult = "added";
  sessionComposerReferences.update(
    composerDraftScope(projectId, sessionId),
    (previous) => {
      const references = previous ?? [];
      if (
        references.some(
          (item) => item.kind === reference.kind && item.id === reference.id,
        )
      ) {
        result = "duplicate";
        return references;
      }
      if (references.length >= MAX_COMPOSER_REFERENCES) {
        result = "limit";
        return references;
      }
      return [...references, reference];
    },
  );
  return result;
}

export function composerReferenceCount(
  projectId: string,
  sessionId: string,
): number {
  return (
    sessionComposerReferences.read(composerDraftScope(projectId, sessionId))
      ?.length ?? 0
  );
}

export function resetSessionComposerDrafts() {
  for (const state of [
    sessionComposerText,
    sessionComposerReferences,
    sessionComposerSkills,
    sessionComposerQuickAction,
    sessionComposerSubmitting,
    sessionComposerEditing,
    sessionComposerChangingMode,
    sessionComposerError,
    sessionComposerPermissionTier,
  ])
    state.reset();
}
