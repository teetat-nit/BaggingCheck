# ADR-008: Where the data-layer invariants are enforced

- Status: Accepted
- Date: 2026-12-02
- Deciders: Tech Lead (@Teetat)
- Relates to: SPEC sections 1, 4, 5, 7 (SEC-03, SEC-13)

## Context

SPEC section 4 defines three DB roles, RLS on four tables, append-only versions and an audit
trail. The spec is silent on some mechanics; this ADR records the choices (ground rule 8).

## Decisions

1. **Roles are created by a bootstrap step, not by Prisma migrations.**
   `apps/api/scripts/db-bootstrap.ts` (idempotent) creates `bagcheck_migrator`, `bagcheck_api`,
   `bagcheck_readonly` and the database, using an admin connection. Migrations then run as
   `bagcheck_migrator` (the owner) and `GRANT` to the other two. Locally the migrator gets
   `CREATEDB` for `prisma migrate dev`'s shadow DB; never in AWS.

2. **Grants are column-level for INSERT and UPDATE.** Server-owned columns (`created_at`,
   `rules_version`, `current_version_no` on insert, `photo.status`/`confirmed_at` on insert)
   always take DB values. So the API can't backdate rows or insert a photo as `confirmed`
   without passing the S3 checksum check. Tighter than SPEC's "SELECT/INSERT on all tables".

3. **`audit_log` is written only by `SECURITY DEFINER` triggers.** The API role has SELECT
   but no INSERT on it, so the app can't forge or remove audit entries.

4. **Invariants are also triggers, not only grants**, so they bind the owner too:
   append-only `version` / `version_photo` / `audit_log` / confirmed `photo`; `lot_no`,
   `area_id` fixed at creation; `current_version_no` advances by exactly 1 and only to an
   existing version; a version's `version_no` must be `current + 1` (SQLSTATE 40001 →
   API 409) and its `area_rules_version` is copied from the Area by the DB; Area code locked
   after first use; Area delete blocked while in use; rule changes bump `rules_version`;
   retired Areas accept no new Lots.

5. **A Lot is claimed at its first presign.** `photo.record_id` is NOT NULL, but photos are
   uploaded before the first save. So the first presign creates `evidence_record` with
   `current_version_no = 0`, which fixes its Area. `GET /records/{lotNo}` treats version 0
   as "new" (404 `LOT_NOT_FOUND`) but still returns `AREA_MISMATCH` to other Areas.
   Abandoned version-0 claims get a cleanup rule in M7.

6. **Pending-photo cleanup goes through `purge_stale_pending_photos(uuid[])`**, a
   `SECURITY DEFINER` function that can only delete pending, unreferenced photos older than
   24 h. So `bagcheck_api` keeps no DELETE on `photo` (spec test 5) and the job still works.

7. **RLS policy shape.** Read = any `user_area` role in the Area, or `app.all_areas='true'`
   (QA/CS). Write = `operator` role in that Area only; `all_areas` never grants writes.
   `created_by` / `uploaded_by` must equal `app.user_id`. Missing context fails closed.
   `bagcheck_readonly` has a `USING (true)` SELECT policy for reporting.
   Not covered by RLS (guarded in the API, M2/M5): which Areas an Area admin may administer.

8. **`photo.created_at` and `photo.confirmed_at` were added** (not in the SPEC table); the
   24 h cleanup needs the first, the confirm audit the second.

## Consequences

- Every new table needs explicit GRANTs in its migration (deny by default).
- If Prisma ever needs to write a server-owned column, the fix is a trigger or default, not a
  wider grant.
- `prisma migrate dev` ignores triggers/policies/CHECKs when diffing, so they live only in
  hand-written SQL migrations, which are reviewed like code.
