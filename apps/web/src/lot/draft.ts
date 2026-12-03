import { type AreaRules, type AreaRuleViolation, checkAreaRules } from '@bagcheck/contracts';
import type { EncodedPhoto } from '../photos/compress.js';

/**
 * The operator's unsaved changes to one Lot (spec section 6): photos removed from the current
 * version and new photos taken now. Memory only; dropped after save or when leaving the Lot
 * (PDPA, SEC-14).
 */
export type NewPhotoStatus = 'uploading' | 'done' | 'failed';

export interface NewPhoto {
  key: string;
  photo: EncodedPhoto;
  /** Object URL for the thumbnail; revoked when the photo leaves the draft. */
  previewUrl: string;
  status: NewPhotoStatus;
  progress: number;
  photoId?: string;
  errorCode?: string;
}

export interface DraftState {
  /** Photo ids of the current version the operator removed. */
  removed: string[];
  added: NewPhoto[];
}

export const emptyDraft: DraftState = { removed: [], added: [] };

export type DraftAction =
  | { type: 'add'; item: NewPhoto }
  | { type: 'progress'; key: string; progress: number }
  | { type: 'uploaded'; key: string; photoId: string }
  | { type: 'failed'; key: string; errorCode: string }
  | { type: 'retry'; key: string }
  | { type: 'discard'; key: string }
  | { type: 'toggleRemove'; photoId: string }
  /** After a 409 reload: keep the new photos, forget removals made against the old version. */
  | { type: 'rebase' };

const patch = (s: DraftState, key: string, p: Partial<NewPhoto>): DraftState => ({
  ...s,
  added: s.added.map((a) => (a.key === key ? { ...a, ...p } : a)),
});

export const draftReducer = (s: DraftState, a: DraftAction): DraftState => {
  switch (a.type) {
    case 'add':
      return { ...s, added: [...s.added, a.item] };
    case 'progress':
      return patch(s, a.key, { progress: a.progress });
    case 'uploaded':
      return patch(s, a.key, { status: 'done', progress: 1, photoId: a.photoId });
    case 'failed':
      return patch(s, a.key, { status: 'failed', errorCode: a.errorCode });
    case 'retry':
      return {
        ...s,
        added: s.added.map((x) => {
          if (x.key !== a.key) return x;
          const { errorCode: _cleared, ...rest } = x;
          return { ...rest, status: 'uploading', progress: 0 };
        }),
      };
    case 'discard':
      return { ...s, added: s.added.filter((x) => x.key !== a.key) };
    case 'toggleRemove':
      return {
        ...s,
        removed: s.removed.includes(a.photoId)
          ? s.removed.filter((id) => id !== a.photoId)
          : [...s.removed, a.photoId],
      };
    case 'rebase':
      return { ...s, removed: [] };
  }
};

export interface DraftSummary {
  /** Photo ids to save, in display order: kept current photos, then new ones. */
  photoIds: string[];
  addedCount: number;
  removedCount: number;
  /** Photos the version will have once uploads finish (failed ones excluded). */
  total: number;
  changed: boolean;
  uploading: boolean;
  failed: boolean;
  /** Room for another photo under the Area maximum. */
  canAddMore: boolean;
  violation: AreaRuleViolation | null;
  canSave: boolean;
}

export const summarize = (
  draft: DraftState,
  currentPhotoIds: string[],
  rules: AreaRules,
  reason: string,
): DraftSummary => {
  const kept = currentPhotoIds.filter((id) => !draft.removed.includes(id));
  const live = draft.added.filter((a) => a.status !== 'failed');
  const done = draft.added.flatMap((a) => (a.status === 'done' && a.photoId ? [a.photoId] : []));
  const removedCount = currentPhotoIds.length - kept.length;
  const total = kept.length + live.length;
  const changed = draft.added.length > 0 || removedCount > 0;
  const uploading = draft.added.some((a) => a.status === 'uploading');
  const failed = draft.added.some((a) => a.status === 'failed');
  const violation = checkAreaRules(rules, {
    photoCount: total,
    reason,
    isUpdate: currentPhotoIds.length > 0,
  });
  return {
    photoIds: [...kept, ...done],
    addedCount: draft.added.length,
    removedCount,
    total,
    changed,
    uploading,
    failed,
    canAddMore: total < rules.maxPhotos,
    violation,
    canSave: changed && !uploading && !failed && violation === null,
  };
};
