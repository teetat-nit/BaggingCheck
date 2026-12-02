/**
 * Entra ID app roles (the `roles` claim). Spec section 1.
 * Area membership is NOT in the token; it lives in the app DB (`user_area`, ADR-006).
 */
export const AppRole = {
  Operator: 'Operator',
  Supervisor: 'Supervisor',
  AreaAdmin: 'AreaAdmin',
  QaCs: 'QaCs',
} as const;
export type AppRole = (typeof AppRole)[keyof typeof AppRole];

export const ALL_APP_ROLES: readonly AppRole[] = Object.values(AppRole);

/** Narrow untrusted strings (e.g. an IdP `roles` claim) to known app roles. */
export const isAppRole = (value: unknown): value is AppRole =>
  typeof value === 'string' && (ALL_APP_ROLES as readonly string[]).includes(value);

/** Per-Area role stored in `user_area.role`. QA/CS is global, so it has no per-Area row. */
export const AreaRole = {
  operator: 'operator',
  supervisor: 'supervisor',
  area_admin: 'area_admin',
} as const;
export type AreaRole = (typeof AreaRole)[keyof typeof AreaRole];

/** Roles that may read every Area (sets `app.all_areas = 'true'` for RLS). */
export const ALL_AREA_READ_ROLES: readonly AppRole[] = [AppRole.QaCs];

export const canReadAllAreas = (roles: readonly string[]): boolean =>
  roles.some((r) => (ALL_AREA_READ_ROLES as readonly string[]).includes(r));
