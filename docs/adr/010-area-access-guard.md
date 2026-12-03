# ADR-010: Area access guard and the cross-Area Lot lookup

- Status: Accepted
- Date: 2026-12-03
- Deciders: Tech Lead (@Teetat)
- Relates to: SPEC section 1 (invariant 4), section 5 (`AREA_MISMATCH`), section 7 (SEC-01, SEC-03), tests 3 and 4

## Context

Every Lot belongs to one Area, and users may only touch Lots in their assigned Areas
(QA/CS: read all). The spec wants an Area check in three layers (API Gateway → NestJS → RLS),
says "never trust a client-sent Area alone", and wants an operator who scans another Area's
Lot to get **403 `AREA_MISMATCH`**, not "not found", so the poka-yoke is visible on the line.

Row-Level Security alone can't do that last part: it hides another Area's Lot entirely, so
the API would only ever see "no such Lot".

## Decision

1. **`@AreaScope({ need, lotNo?, areaId? })`** on a route attaches `AreaGuard`. Route guards run
   after the global `AuthGuard` and `RolesGuard`, so the order is always authenticate →
   app role → Area. QA/CS all-Areas access never grants `write` or `admin`. `need` is:
   - `read`: any role in the Area, or QA/CS;
   - `write`: `operator` in that Area, and the Area is active (else `AREA_RETIRED`);
   - `admin`: `area_admin` in that Area (retired Areas included).
2. **The Area always comes from the database.** Membership is read from `user_area` on every
   Area-scoped request, never from the token or the client. If the route has a Lot, the Lot's
   real Area decides; a client `areaId` that differs is refused (`lot_in_other_area`).
3. **`app_lot_area(lot_no)`** is a `SECURITY DEFINER` function that returns only the Lot's
   `area_id`, callable only by `bagcheck_api`. It lets the guard tell "another Area's Lot"
   (403) from "new Lot" (404 or create) without weakening RLS on any table.
4. **The rule is a pure function** (`decideAreaAccess`) with exhaustive unit tests; the guard
   only gathers inputs (one short `withRls` transaction) and maps the result to HTTP.
5. Refusals log `AreaMismatchBlocked` with userId, need and reason (the section 12 KPI); the
   response names no other Area or Lot details.

## Consequences

- **Disclosure:** any signed-in user can learn _that_ a Lot No. exists in some other Area (403
  vs 404), never which Area or anything about it. Accepted: that is the purpose of the
  poka-yoke, and Lot numbers are printed on the bags.
- **Cost/latency:** one indexed query (+ one function call when a Lot is involved) per
  Area-scoped request, inside the same DB connection. No caching, so a removed assignment
  takes effect immediately.
- **M3/M5 usage:** `GET /records/:lotNo` (`read`, lotNo), `POST .../photos:presign` and
  `POST .../versions` (`write`, lotNo + body `areaId`), `/admin/areas/:id/users` (`admin`, id).
- Spec test 3 and 4 are proven on probe routes now (unit and real-DB integration tests) and
  will be repeated on the real endpoints when they land in M3.
