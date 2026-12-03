import type { UsableArea } from '@bagcheck/contracts';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { useAuth } from '../auth/useAuth.js';
import { fetchAreas } from '../lib/records-api.js';

/**
 * The Area an Operator is working in (spec section 6: pick one after sign-in if there are
 * several; remember it in localStorage). Only the Area id is stored: it is not personal data,
 * and the API re-checks it on every write (SEC-01: never trust a client-sent Area alone).
 */
const storageKey = (userId: string) => `bagcheck.workArea.${userId}`;
const CHANGE_EVENT = 'bagcheck:workArea';

const read = (userId: string): string | null => {
  try {
    return localStorage.getItem(storageKey(userId));
  } catch {
    return null; // storage disabled (private mode): the picker simply shows again
  }
};

const subscribe = (cb: () => void) => {
  window.addEventListener(CHANGE_EVENT, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(CHANGE_EVENT, cb);
    window.removeEventListener('storage', cb);
  };
};

export interface WorkArea {
  /** Areas where the user is an Operator (the only ones they can save in). */
  areas: UsableArea[];
  isPending: boolean;
  isError: boolean;
  /** The chosen Area; auto-chosen when there is exactly one. */
  current: UsableArea | null;
  choose: (areaId: string | null) => void;
}

export const useWorkArea = (): WorkArea => {
  const { me } = useAuth();
  const userId = me?.id ?? 'anonymous';
  const query = useQuery({
    queryKey: ['areas', userId],
    queryFn: ({ signal }) => fetchAreas(signal),
    staleTime: 5 * 60_000,
  });
  const stored = useSyncExternalStore(
    subscribe,
    () => read(userId),
    () => null,
  );

  const choose = useCallback(
    (areaId: string | null) => {
      try {
        if (areaId) localStorage.setItem(storageKey(userId), areaId);
        else localStorage.removeItem(storageKey(userId));
      } catch {
        // ignore: the choice then lasts until reload only
      }
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [userId],
  );

  const areas = (query.data ?? []).filter((a) => a.myRoles.includes('operator'));
  const current =
    areas.find((a) => a.id === stored) ?? (areas.length === 1 ? (areas[0] ?? null) : null);

  return { areas, isPending: query.isPending, isError: query.isError, current, choose };
};
