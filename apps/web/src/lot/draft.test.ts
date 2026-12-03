import { describe, expect, it } from 'vitest';
import { type DraftState, draftReducer, emptyDraft, type NewPhoto, summarize } from './draft.js';

const rules = { minPhotos: 2, maxPhotos: 3, reasonRequiredOnUpdate: true };
const photo = (key: string): NewPhoto => ({
  key,
  photo: { blob: new Blob(['x']), width: 1, height: 1, takenAt: '2026-12-04T00:00:00.000Z' },
  previewUrl: `blob:${key}`,
  status: 'uploading',
  progress: 0,
});
const run = (...actions: Parameters<typeof draftReducer>[1][]): DraftState =>
  actions.reduce(draftReducer, emptyDraft);

describe('draft reducer', () => {
  it('tracks upload progress, success, failure and retry', () => {
    let s = run({ type: 'add', item: photo('a') }, { type: 'progress', key: 'a', progress: 0.5 });
    expect(s.added[0]).toMatchObject({ status: 'uploading', progress: 0.5 });
    s = draftReducer(s, { type: 'failed', key: 'a', errorCode: 'UPLOAD_FAILED' });
    expect(s.added[0]).toMatchObject({ status: 'failed', errorCode: 'UPLOAD_FAILED' });
    s = draftReducer(s, { type: 'retry', key: 'a' });
    expect(s.added[0]).toMatchObject({ status: 'uploading', progress: 0 });
    expect(s.added[0]).not.toHaveProperty('errorCode');
    s = draftReducer(s, { type: 'uploaded', key: 'a', photoId: 'p-a' });
    expect(s.added[0]).toMatchObject({ status: 'done', progress: 1, photoId: 'p-a' });
    expect(draftReducer(s, { type: 'discard', key: 'a' }).added).toEqual([]);
  });

  it('toggles removal of current photos; rebase (409 reload) forgets removals only', () => {
    let s = run({ type: 'toggleRemove', photoId: 'c1' }, { type: 'add', item: photo('a') });
    expect(s.removed).toEqual(['c1']);
    expect(draftReducer(s, { type: 'toggleRemove', photoId: 'c1' }).removed).toEqual([]);
    s = draftReducer(s, { type: 'rebase' });
    expect(s.removed).toEqual([]);
    expect(s.added).toHaveLength(1);
  });
});

describe('summarize (spec section 6: Save disabled when nothing changed or a rule fails)', () => {
  it('new Lot: nothing to save until the minimum is uploaded', () => {
    expect(summarize(emptyDraft, [], rules, '')).toMatchObject({ changed: false, canSave: false });

    const one = run(
      { type: 'add', item: photo('a') },
      { type: 'uploaded', key: 'a', photoId: 'p1' },
    );
    expect(summarize(one, [], rules, '')).toMatchObject({
      total: 1,
      violation: 'RULE_MIN_PHOTOS',
      canSave: false,
    });

    const two = run(
      { type: 'add', item: photo('a') },
      { type: 'uploaded', key: 'a', photoId: 'p1' },
      { type: 'add', item: photo('b') },
    );
    expect(summarize(two, [], rules, '')).toMatchObject({ uploading: true, canSave: false });
    const ready = draftReducer(two, { type: 'uploaded', key: 'b', photoId: 'p2' });
    expect(summarize(ready, [], rules, '')).toMatchObject({
      photoIds: ['p1', 'p2'],
      addedCount: 2,
      canSave: true,
      canAddMore: true,
    });
  });

  it('a failed upload blocks save until retried or removed, and does not count', () => {
    const s = run(
      { type: 'add', item: photo('a') },
      { type: 'uploaded', key: 'a', photoId: 'p1' },
      { type: 'add', item: photo('b') },
      { type: 'uploaded', key: 'b', photoId: 'p2' },
      { type: 'add', item: photo('c') },
      { type: 'failed', key: 'c', errorCode: 'UPLOAD_FAILED' },
    );
    expect(summarize(s, [], rules, '')).toMatchObject({ total: 2, failed: true, canSave: false });
  });

  it('update: keeps current order, appends new photos, and requires a reason', () => {
    const s = run(
      { type: 'toggleRemove', photoId: 'c2' },
      { type: 'add', item: photo('a') },
      { type: 'uploaded', key: 'a', photoId: 'p1' },
    );
    expect(summarize(s, ['c1', 'c2'], rules, ' ')).toMatchObject({
      photoIds: ['c1', 'p1'],
      removedCount: 1,
      violation: 'REASON_REQUIRED',
      canSave: false,
    });
    expect(summarize(s, ['c1', 'c2'], rules, 'retake')).toMatchObject({ canSave: true });
  });

  it('stops adding at the Area maximum', () => {
    expect(summarize(emptyDraft, ['c1', 'c2', 'c3'], rules, '').canAddMore).toBe(false);
  });
});
