# ADR-000: Well-Architected pillar priorities for BagCheck

- Status: Accepted
- Date: 2026-12-02
- Deciders: Tech Lead (@Teetat)

## Context

BagCheck v1 has low, shift-based traffic (pilot: ~100 Lots/day, design target ~1,000/day) and
a photo store that grows ~0.75 TB/year at full rollout. The team asked that design trade-offs
follow the AWS Well-Architected Framework with an explicit priority order.

## Decision

When two options both meet the spec, choose by these weights:

| Rank | Pillar      | Weight | What it means here                                             |
| ---- | ----------- | -----: | -------------------------------------------------------------- |
| 1    | Cost        |    40% | Pay per use; nothing that bills 24/7 unless it earns it        |
| 2    | Scalability |    25% | Reach 4+ Areas and 1M records by configuration, not redesign   |
| 3    | Security    |    20% | Defence in depth beyond the SPEC section 7 baseline            |
| 4    | Performance |    15% | Meet the SPEC section 8 SLOs; don't over-buy speed beyond them |

**Security is a floor, not a weight.** Every SPEC section 7 control (SEC-01…SEC-15) is
mandatory whatever the cost (spec ground rule 4). The 20% weight only ranks _extra_ hardening
above that floor. Reliability, Operational Excellence and Sustainability are not weighted
but must not regress (99.5% business-hours availability, RPO 15 min / RTO 4 h).

## How the weights showed up in M0 + M1

| Decision                                                                             | Pillar(s)                     |
| ------------------------------------------------------------------------------------ | ----------------------------- |
| `/health` never opens a DB connection unless `HEALTH_DB_CHECK=true` and `?deep=true` | Cost (Aurora can auto-pause)  |
| No eager `$connect()`; pool `max=1` per Lambda; 10 s idle timeout                    | Cost, Scalability             |
| No RDS Proxy (it would keep Aurora awake)                                            | Cost                          |
| One retry on connect errors + 30 s connect timeout + 503 `Retry-After`               | Performance, Reliability      |
| UUID v7 ids (time-ordered, compact B-tree inserts at 1M+ rows)                       | Scalability, Performance      |
| One `UNIQUE (record_id, version_no)` instead of a second DESC index                  | Cost (write I/O), Performance |
| Area rules as data + `rules_version`; new Areas need no code                         | Scalability                   |
| RLS + column-level grants + append-only triggers + audit triggers                    | Security                      |
| Photo can't be inserted as `confirmed`; `created_at` can't be backdated              | Security                      |
| No runtime dependencies added beyond the spec stack; `dotenv` not shipped            | Security (supply chain), Cost |
| pnpm `allowBuilds` allow-list; exact version pins; `effect` CVE override             | Security                      |
| Web: no UI framework, lazy routes; 108 KB gzip initial JS vs 250 KB budget           | Performance, Cost (egress)    |
| PWA caches app shell only; no API/photo caching on device                            | Security (PDPA)               |

## Consequences

- Infra (M6) must keep this order: e.g. 1-AZ interface endpoints in Dev/Test, no NAT gateway,
  Lambda arm64, S3 lifecycle tiers, log retention limits (SPEC section 9).
- Provisioned concurrency or a non-zero min ACU is only added if a measured SLO fails
  (SPEC sections 8 and 15/D10), and the cost delta is recorded in `docs/cost.md`.
