import { useCallback, useEffect, useReducer, useRef } from 'react';
import { ApiError } from '../lib/api.js';
import type { EncodedPhoto } from '../photos/compress.js';
import { createLimiter, isAbort } from '../photos/retry.js';
import { uploadPhoto } from '../photos/upload.js';
import { type DraftState, draftReducer, emptyDraft } from './draft.js';

/** Spec section 6: up to 3 uploads in parallel (shared by every Lot screen). */
const limit = createLimiter(3);

const errorCodeOf = (err: unknown): string =>
  err instanceof ApiError ? (err.code ?? `HTTP_${err.status}`) : 'UPLOAD_FAILED';

export interface LotDraft {
  state: DraftState;
  addPhoto: (photo: EncodedPhoto) => void;
  retry: (key: string) => void;
  /** Cancels an upload in progress, or drops a new photo from the draft. */
  discard: (key: string) => void;
  toggleRemove: (photoId: string) => void;
  rebase: () => void;
}

export const useLotDraft = (lotNo: string, areaId: string | null): LotDraft => {
  const [state, dispatch] = useReducer(draftReducer, emptyDraft);
  const controllers = useRef(new Map<string, AbortController>());
  const previews = useRef(new Map<string, string>());
  const photos = useRef(new Map<string, EncodedPhoto>());

  const start = useCallback(
    (key: string, photo: EncodedPhoto) => {
      if (!areaId) return;
      const ctl = new AbortController();
      controllers.current.set(key, ctl);
      void limit(() =>
        uploadPhoto({
          lotNo,
          areaId,
          photo,
          signal: ctl.signal,
          onProgress: (progress) => {
            dispatch({ type: 'progress', key, progress });
          },
        }),
      ).then(
        (photoId) => {
          dispatch({ type: 'uploaded', key, photoId });
        },
        (err: unknown) => {
          if (!isAbort(err)) dispatch({ type: 'failed', key, errorCode: errorCodeOf(err) });
        },
      );
    },
    [lotNo, areaId],
  );

  const addPhoto = useCallback(
    (photo: EncodedPhoto) => {
      const key = crypto.randomUUID();
      const previewUrl = URL.createObjectURL(photo.blob);
      previews.current.set(key, previewUrl);
      photos.current.set(key, photo);
      dispatch({
        type: 'add',
        item: { key, photo, previewUrl, status: 'uploading', progress: 0 },
      });
      start(key, photo);
    },
    [start],
  );

  const retry = useCallback(
    (key: string) => {
      const photo = photos.current.get(key);
      if (!photo) return;
      dispatch({ type: 'retry', key });
      start(key, photo);
    },
    [start],
  );

  const discard = useCallback((key: string) => {
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
    const url = previews.current.get(key);
    if (url) URL.revokeObjectURL(url);
    previews.current.delete(key);
    photos.current.delete(key);
    dispatch({ type: 'discard', key });
  }, []);

  // Leaving the Lot (or saving, which navigates away) drops every photo from memory.
  useEffect(() => {
    const ctl = controllers.current;
    const urls = previews.current;
    const blobs = photos.current;
    return () => {
      for (const c of ctl.values()) c.abort();
      for (const u of urls.values()) URL.revokeObjectURL(u);
      ctl.clear();
      urls.clear();
      blobs.clear();
    };
  }, []);

  return {
    state,
    addPhoto,
    retry,
    discard,
    toggleRemove: useCallback((photoId: string) => {
      dispatch({ type: 'toggleRemove', photoId });
    }, []),
    rebase: useCallback(() => {
      dispatch({ type: 'rebase' });
    }, []),
  };
};
