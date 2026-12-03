import type { AreaRole } from './roles.js';

export const AreaStatus = {
  active: 'active',
  retired: 'retired',
} as const;
export type AreaStatus = (typeof AreaStatus)[keyof typeof AreaStatus];

/** Area code: 2–10 upper-case letters or digits (spec section 4). Locked after first use. */
export const AREA_CODE_PATTERN = /^[A-Z0-9]{2,10}$/;

/** Hard upper bound on photos per version, regardless of Area rules (cost + abuse guard). */
export const MAX_PHOTOS_PER_VERSION_CEILING = 50;

/** Defaults until Area owners confirm per-Area values (decision D5). */
export const DEFAULT_AREA_RULES = {
  minPhotos: 1,
  maxPhotos: 10,
  reasonRequiredOnUpdate: true,
} as const;

export interface AreaRules {
  minPhotos: number;
  maxPhotos: number;
  reasonRequiredOnUpdate: boolean;
}

export type AreaRuleViolation = 'RULE_MIN_PHOTOS' | 'RULE_MAX_PHOTOS' | 'REASON_REQUIRED';

/**
 * Checks a save against the Area rules in force at save time (domain invariant 6).
 * `isUpdate` is true when the Lot already has at least one version.
 */
export const checkAreaRules = (
  rules: AreaRules,
  save: { photoCount: number; reason?: string | null; isUpdate: boolean },
): AreaRuleViolation | null => {
  if (save.photoCount < rules.minPhotos) return 'RULE_MIN_PHOTOS';
  if (save.photoCount > rules.maxPhotos) return 'RULE_MAX_PHOTOS';
  if (save.isUpdate && rules.reasonRequiredOnUpdate && !save.reason?.trim()) {
    return 'REASON_REQUIRED';
  }
  return null;
};

/** One entry of GET /areas: an active Area the caller may use, with its rules. */
export interface UsableArea {
  id: string;
  code: string;
  nameTh: string;
  nameEn: string;
  rules: AreaRules & { rulesVersion: number };
  /** Caller's roles here; empty when visible only through QA/CS all-Areas read. */
  myRoles: AreaRole[];
}

export interface UsableAreasResponse {
  areas: UsableArea[];
}
