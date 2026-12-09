# ADR-014: Report and Area admin (M5): who manages what, delete, zip export

- Status: Accepted
- Date: 2026-12-04
- Deciders: Tech Lead (@Teetat)
- Amends: SPEC section 5 (endpoint table: `POST /records/{lotNo}/export`, `/admin/*`)

## Context

M5 builds the Supervisor report and the Area admin screens. The spec lists the endpoints and
screens, but it leaves five points open:

1. Who may create an Area. A new Area has no `area_admin` yet, so `@AreaScope({ need: 'admin' })`
   has nothing to check against.
2. Which roles an Area admin may give. If they could give `area_admin`, any Area admin could
   create more admins.
3. The prototype's admin form has a **Delete** button, but the spec only says "create, edit,
   retire". The `area_guard` trigger already refuses to delete an Area that is in use.
4. How to build the zip. API Gateway answers at most 10 MB, and the Lambda path (ADR-002) has
   a 6 MB response limit. A Lot can hold up to 50 photos of about 300 KB each.
5. The user-assignment screen needs a list of users to pick from, but the spec has no endpoint
   for it.

## Decision

1. **Any Area admin may create an Area, and becomes its `area_admin`** in the same transaction.
   Every other admin call is limited to Areas the caller administers (`@AreaScope({ need:
'admin' })`, checked against the DB). `GET /admin/areas` lists only those Areas.
2. **Area admins may give only `operator` and `supervisor`** (`ASSIGNABLE_AREA_ROLES`). The
   matching app role (`Operator` / `Supervisor`) is granted with the assignment, so the user
   can use it at once. Appointing an `area_admin` stays a system-administrator task (seed /
   CLI). Assigning twice changes nothing. Removing a user from an Area leaves their app role
   in place: without an Area it gives them no data.
3. **Delete only an Area that has never been used.** `DELETE /admin/areas/{id}` refuses an
   Area with Lots (`AREA_IN_USE`, 409); retire it instead. `bagcheck_api` gets `DELETE` on
   `area` (migration `20261205000000_report_admin`). The `area_guard` trigger stays the
   backstop, also against a race with a first save. The Area's role rows go in the same
   transaction, and the audit triggers record both deletes.
4. **The API builds the zip, stores it, and returns a presigned link to it.**
   `POST /records/{lotNo}/export` (optional `versionNo`, so the version picker can export an
   older version) reads the photos from S3, 5 at a time. It packs them, with a `manifest.csv`,
   into a stored (uncompressed: JPEG does not shrink) zip written by our own code (`reports/zip.ts`,
   no new dependency). The zip goes to `exports/{area}/{lot}/{uuid}.zip` with SSE-KMS and a
   SHA-256 checksum. The API returns a 10-minute presigned GET with a `Content-Disposition` file
   name. A bucket lifecycle rule deletes `exports/` after 1 day (`EXPORT_EXPIRY_DAYS`). The task
   role may read and write `exports/*` as well as `photos/*`, and nothing else.
   - Manifest cells that look like spreadsheet formulas (`= + - @`) are prefixed with `'`.
5. **`GET /admin/users`** (Area admin only) lists active and disabled users: id, display name,
   local username, app roles. It never returns email.

## Consequences

- Area admins manage Areas and people without IT tickets (ADR-006). They cannot widen their
  own reach beyond the Areas they create or administer.
- The zip path works the same behind API Gateway and Lambda. The API holds up to about 15 MB
  (50 × 300 KB) in memory for one export. That is fine on the POC task (1024 MB). Revisit if the
  photo limits grow: the option is a streaming multipart upload.
- Report zips are copies of evidence, so the 1-day lifecycle keeps them short-lived (PDPA). The
  originals under `photos/` are untouched.
- The audit view shows Area changes and role changes filed under the Area, with old → new
  values and the name of the user whose role changed.
