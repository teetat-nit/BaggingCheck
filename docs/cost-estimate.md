# BagCheck: AWS cost estimate, budget proposal and growth forecast (serverless, Thailand Region)

- Date: 2026-12-14. Prices: AWS Price List API on that date, **Asia Pacific (Thailand),
  ap-southeast-7**. On-Demand list prices in USD, without tax, credits or free tier, unless a line
  says "Savings Plan".
- Design: **serverless first in every environment**, as in [SPEC](SPEC.md) sections 2, 9 and 10:
  - Lambda for the API; API Gateway HTTP API; Aurora PostgreSQL **Serverless v2**.
  - S3 for photos; CloudFront and WAF for the web app.
  - Three environments: Dev, Test and Prod.
- **Dev and Test run only in business hours**: Monday to Friday, 08:00–17:00 Thailand time. They
  are off at night and at weekends (section 5).
- Forecast: from the pilot to every warehouse, then to external users (customers and
  stakeholders).
- Status: a planning estimate for decision D8 (monthly budget). Replace it with measured costs
  after 2–3 months in Prod. The current AWS account allows only Sydney, so using Thailand needs GC
  to approve the Region (decision P4 / D3). Sydney costs about 7–10% more.

## 1. Summary

For a fixed ceiling of USD 300 a month, see section 1a.

| Phase                               | Who uses it                                           | Lots per day | Monthly cost, all environments | **Proposed monthly budget** |
| ----------------------------------- | ----------------------------------------------------- | -----------: | -----------------------------: | --------------------------: |
| P1. Pilot                           | 1 line, 10–20 users                                   |          100 |                        USD 165 |                 **USD 200** |
| P2. Factory rollout                 | 4 Areas, 200 users, 2 shifts                          |        1,000 |                    USD 240–250 |                 **USD 325** |
| P3. Enterprise (factory)            | 200 users, 24/7, standby DB, backup copy in Singapore |        1,000 |                 USD 400–420 \* |                 **USD 525** |
| P4. All warehouses                  | about 5 sites, 600 users, 24/7                        |        3,000 |                 USD 590–660 \* |                 **USD 825** |
| P5. All warehouses + external users | 600 staff + 1,000 customers or stakeholders           |        3,000 |                 USD 670–735 \* |                 **USD 925** |

\* With a 1-year Database Savings Plan from P3 onwards, counted at 20% off the Aurora compute
(AWS lists up to 35% for Aurora, serverless included). Without the plan, P3 costs USD 450–470, P4
USD 670–740 and P5 USD 760–830 a month. The proposed budgets cover both cases.

- Ranges run from year 1 to year 3. Photos are kept, so storage and the copies in Singapore grow
  each year.
- Budgets include about 25% contingency for usage growth and estimate error. Set AWS Budgets
  alerts at 50%, 80% and 100% of the budget.
- In THB, at a planning rate of 34 THB per USD (replace it with Finance's rate): P1 is about THB
  6,800 a month, P2 THB 11,050, P3 THB 17,850, P4 THB 28,050 and P5 THB 31,450.
- Add 7% VAT where it applies. Optional: AWS Business Support costs the greater of USD 100 or 10%
  of usage a month; leave it out if GC's organization already provides support.

**Indicative timeline** (to be set by the business): P1–P2 in year 1, P3 when BagCheck becomes
business-critical, P4 in year 2, P5 in year 2–3.

**Yearly budget:** about USD 2,400–3,900 in year 1 (P1 to P2), USD 6,300–9,900 in year 2 (P3 to
P4), and about USD 11,100 a year at P5.

## 1a. Budget plan with a ceiling of USD 300 a month

The question: how much work can BagCheck carry if the AWS bill for Prod, Dev and Test together must
stay at or below USD 300 a month?

**Planning rule.** Aim for at most **USD 255 a month**, which leaves 15% headroom under the USD 300
ceiling. The limits below use the **year-3 cost**, when the stored photos are at their largest, so
they still hold after 3 years.

### How much fits

Lots per day that each way of running Prod can carry within the budget (Thailand prices, Dev and
Test on business hours only):

| How Prod runs                                                                  | Safe plan (≤ USD 255) | Absolute ceiling (≤ USD 300) | About how many users ¹ |
| ------------------------------------------------------------------------------ | --------------------: | ---------------------------: | ---------------------: |
| A. As in the SPEC today: 2 shifts × 26 days, 3 VPC endpoints, Test always kept |                 1,050 |                        1,700 |                    210 |
| **B. Lean ², 2 shifts × 26 days (recommended)**                                |             **2,100** |                        2,750 |                **420** |
| C. Lean, 24/7 (3 shifts), no standby                                           |       1,150 (1,450 ³) |              1,550 (1,950 ³) |                230–290 |
| D. Lean, 24/7 + standby reader                                                 |           500 (850 ³) |                950 (1,350 ³) |                100–170 |
| E. Lean, 24/7 + standby + backup copy in Singapore                             |           400 (650 ³) |                700 (1,000 ³) |                 80–130 |

¹ About 5 Lots per user per day (1,000 Lots ↔ 200 users, as in section 2). Peak use of 100
people at once fits every row.
² **Lean** means two changes to the SPEC design:

- Keep only the Secrets Manager VPC endpoint. KMS and Logs are not needed from inside the VPC:
  Lambda writes logs itself, and S3 does the KMS work. M6 must test this. If it fails, use row A.
- Create the Test environment only for SIT/UAT cycles. In a month with a test cycle, add about
  USD 32. Row B still stays under USD 300 then.

³ With the Database Savings Plan, counted at 20% off the Aurora compute (1-year commitment).

### What this means for the phases

| Phase                                          | Fits in USD 300?                                                                                         |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| P1 Pilot (100 Lots/day)                        | Yes, easily: about USD 95 a month lean, USD 165 as designed                                              |
| P2 Factory rollout (1,000 Lots/day, 200 users) | Yes: about USD 170–180 lean (row B), USD 240–250 as designed                                             |
| P3 Enterprise (24/7, standby, DR copy)         | Only up to about 650 Lots/day with the Savings Plan (row E). For 1,000 Lots/day plan USD 525 (section 1) |
| P4 All warehouses, P5 External users           | No: plan USD 825–925 (section 1)                                                                         |

**Recommendation for a USD 300 budget:** run Prod as **row B**: serverless, lean, 2 shifts, no
standby. It carries the full factory rollout (P2) with room to grow to about 2,100 Lots/day
(about 420 users) and still stays under USD 255. Availability stays at the SPEC's 99.5%: Aurora
replaces a failed database by itself within minutes, and the daily backups and 35-day restore
stay on. Moving to 24/7 with a standby (P3) needs a bigger budget, or a smaller volume.

### Controls that keep the bill under USD 300

| Control                                                                             | Effect                                                                  |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| AWS Budgets at USD 300, alerts at USD 150 / 240 / 300 (actual and forecast)         | Early warning to the Tech Lead                                          |
| Aurora maximum 2 ACU in Prod (raise only after the load test, with a budget review) | The database can never cost more than about USD 150 a month on 2 shifts |
| Prod database pauses after 60 minutes idle; Dev and Test stop at 17:00              | No database charge at night or at weekends                              |
| Lambda reserved concurrency 50; API Gateway 50 requests/s (burst 100)               | A fault or an attack cannot run up the bill                             |
| Log retention 30 days (Dev/Test), 90 days (Prod); no debug logs in Prod             | Logs stay under USD 10 a month                                          |
| Cost Anomaly Detection                                                              | Flags a sudden jump within a day                                        |
| Review the actual bill monthly against this table                                   | Move to the next row only by decision                                   |

## 2. Assumptions per phase

| Item                                   |     P1 |    P2 |         P3 |     P4 |     P5 |
| -------------------------------------- | -----: | ----: | ---------: | -----: | -----: |
| Internal users                         |     20 |   200 |        200 |    600 |    600 |
| External users (read-only)             |      – |     – |          – |      – |  1,000 |
| Lots saved per day (5 photos, 400 KB)  |    100 | 1,000 |      1,000 |  3,000 |  3,000 |
| Working days a month                   |     26 |    26 |         30 |     30 |     30 |
| Hours the Prod database runs a month   |    234 |   416 | 730 (24/7) |    730 |    730 |
| Average writer size when running (ACU) |    0.5 |   1.0 |        1.5 |    2.0 |    2.5 |
| Standby reader in a second zone (ACU)  |      – |     – |        0.5 |    1.0 |    1.0 |
| Backup copy in Singapore (DR)          |     no |    no |        yes |    yes |    yes |
| New photo storage a month              |   5 GB | 52 GB |      60 GB | 180 GB | 180 GB |
| API calls a month                      | 0.06 M | 0.6 M |      0.7 M |  2.1 M |  2.1 M |

- ACU (Aurora capacity unit) is about 2 GB of memory with matching CPU. Aurora Serverless v2
  scales between the minimum and maximum in 0.5 ACU steps, and in P1–P2 it pauses (0 ACU) when
  nobody uses it.
- Photos (SPEC D4): Standard for 30 days, then Standard-IA, then Glacier Instant Retrieval after
  180 days. Nothing is deleted. At P4 this reaches about 6.5 TB after 3 years.
- External users: about 4 visits a month each, viewing 10 Lots per visit.
- P4 site count, user counts and Lot volumes are placeholders: replace them with the real
  warehouse list.

## 3. Prod by service (year 1, USD a month, before the Savings Plan)

| Service                                                        |      P1 |      P2 |      P3 |      P4 |      P5 |
| -------------------------------------------------------------- | ------: | ------: | ------: | ------: | ------: |
| Aurora Serverless v2: compute (USD 0.18 per ACU-hour)          |    21.1 |    74.9 |   262.8 |   394.2 |   459.9 |
| Aurora: storage, I/O, backup                                   |     0.5 |     3.5 |     4.0 |    11.6 |    11.8 |
| VPC interface endpoints (Secrets Manager, KMS, Logs × 2 zones) |    51.3 |    51.3 |    51.3 |    51.3 |    51.3 |
| Backup copy to Singapore (photos + weekly DB snapshot)         |       – |       – |    16.2 |    47.0 |    47.0 |
| S3 photos (storage, requests, lifecycle)                       |     0.9 |     9.3 |    10.7 |    32.2 |    32.2 |
| Data transfer to the internet (photo views, zips)              |     0.7 |     6.7 |     7.8 |    23.3 |    32.0 |
| WAF (managed rules; Bot Control in P5)                         |     9.0 |     9.5 |     9.6 |    10.7 |    24.8 |
| CloudWatch, X-Ray, RUM (monitoring)                            |     5.1 |     7.6 |     9.3 |    15.7 |    17.0 |
| Lambda + API Gateway                                           |     0.7 |     2.4 |     2.6 |     6.9 |     7.1 |
| KMS key + Secrets Manager                                      |     3.9 |     3.9 |     3.9 |     3.9 |     3.9 |
| CloudFront (web app files)                                     |     0.1 |     0.9 |     1.0 |     3.0 |     3.7 |
| **Prod total**                                                 |  **93** | **170** | **379** | **600** | **691** |
| Database Savings Plan (20% of Aurora compute)                  |       – |       – |   −52.6 |   −78.8 |   −92.0 |
| Dev + Test, scheduled (USD 35 each, section 5)                 |      71 |      71 |      71 |      71 |      71 |
| **All environments**                                           | **164** | **241** | **398** | **592** | **670** |

Everything except the VPC endpoints, WAF, the KMS key and the secrets is billed per use. At P2,
about 40% of Prod is fixed (USD 68 a month); the rest follows the number of Lots saved.

## 4. Keeping the serverless database cheap as it grows

1. **P1–P2: pause when idle.** Minimum 0 ACU, pause after 60 minutes idle (SPEC section 9). With
   2 shifts the database runs about 416 hours a month, not 730.
2. **P3+: the standby reader scales on its own.** Put it in promotion tier 2 or higher, so it
   stays at 0.5–1 ACU instead of copying the writer's size. That saves about USD 130 a month at P3
   compared with a reader that matches the writer. Trade-off: after a failover the new writer
   starts small and needs a few seconds to scale up.
3. **P3+: Database Savings Plan.** Commit to a steady hourly amount for 1 year once 2–3 months of
   24/7 use are measured. AWS lists up to 35% off; this estimate counts 20%.
4. **Set the maximum ACU from the load test** (BC-35): 4 ACU in P1–P3 and 8 ACU in P4–P5. Alarm at
   80% use.
5. For comparison only: a fixed-size reserved database would be about USD 75–140 a month cheaper
   at P4–P5. That is not serverless, so it is not the plan. Look at it again only if the load
   becomes flat 24/7.

## 5. Dev and Test: on in business hours only

Both environments run Monday to Friday, 08:00–17:00 Thailand time, about 195 of 730 hours a month.
This works like the POC today (ADR-013, `infra/lib/office-hours.ts`).

| Dev or Test, per environment                         | Always on | **Scheduled** | How it is switched                                                         |
| ---------------------------------------------------- | --------: | ------------: | -------------------------------------------------------------------------- |
| Aurora Serverless v2 (min 0, pause after 5 min idle) |      11.1 |          11.1 | EventBridge Scheduler stops the cluster at 17:00 and starts it at 07:50    |
| VPC interface endpoints (3 × 1 zone)                 |      25.6 |       **6.8** | A scheduled pipeline job removes them at 17:00 and adds them back at 07:45 |
| Lambda, API Gateway, S3, logs                        |       5.0 |           5.0 | Pay per use: nothing to switch                                             |
| WAF                                                  |       9.1 |           9.1 | Kept: CloudFront still answers, with a "closed" page                       |
| KMS key + Secrets Manager                            |       3.4 |           3.4 | Kept: monthly charges                                                      |
| **Total**                                            |  **54.2** |      **35.4** |                                                                            |

- Saving: USD 19 a month per environment, USD 38 for both (35% of non-Prod).
- Outside the hours the API answers 503. A developer can start an environment on demand
  (`pnpm env:start dev`, as `pnpm poc:start` does today); the next 17:00 run stops it again.
- Aurora stays stopped at most 7 days (AWS restarts it after that). Over a weekend it is stopped
  for about 63 hours, so this is never reached.
- Test can also be destroyed between SIT/UAT cycles. That leaves only the KMS key and the secrets,
  about USD 3 a month.
- Prod is never scheduled: it runs whenever the lines run.

## 6. What else changes as BagCheck grows

**All warehouses (P4)**

- Same single platform: more data, not more servers. New sites are Area data (SPEC section 8).
- Raise the Aurora maximum ACU and the API limits after the load test. Add a per-site dashboard.
- Sites reach BagCheck over the internet (HTTPS). If GC requires a private link from each site, a
  Site-to-Site VPN costs about USD 0.05 per connection-hour (about USD 37 a month per site). It is
  not included above; confirm the price if needed.

**External users: customers and stakeholders (P5)**

- Sign-in for external people: Microsoft Entra External ID (fits ADR-009's pluggable sign-in).
  Microsoft lists the first 50,000 monthly active users as free; confirm this with Microsoft. It is
  billed by Microsoft, not AWS.
- WAF Bot Control and stricter rate limits on the public entry: included above (USD 14 a month).
- Not costed here, but needed first:
  - A read-only "external viewer" role limited to that customer's Lots. This is a new data rule
    (ADR + migration).
  - A PDPA review and data-sharing terms.
  - A penetration test before opening to the internet.
  - Your own domain name and certificate. The certificate is free; a Route 53 hosted zone costs
    about USD 1 a month.

**Enterprise (P3+)**

- Standby Aurora reader in a second Availability Zone: failover within about a minute instead of
  several minutes.
- Weekly database snapshot and all photos copied to Singapore (ap-southeast-1) for disaster
  recovery, at USD 0.08 per GB transferred.
- 35-day point-in-time restore, more alarms, on-call runbooks (SPEC section 12).

## 7. Ways to spend less

| Option                                                                                   | Saving per month                 | Trade-off                                      |
| ---------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| Database Savings Plan at the full rate (up to 35% instead of the 20% counted)            | up to USD 70 at P5               | 1-year commitment                              |
| Keep only the Secrets Manager endpoint (Lambda writes logs itself; S3 does the KMS work) | about USD 43 (Prod + Dev + Test) | Test in M6 that nothing else needs KMS or Logs |
| Destroy Test between SIT/UAT cycles                                                      | about USD 32                     | About 30 minutes to redeploy                   |
| Copy only photos younger than 1 year to Singapore, or use a cheaper archive class there  | USD 10–40 at P4                  | Older photos are restored more slowly          |

## 8. If the API runs on Fargate instead of Lambda (decision DEP-04 / BC-72)

That would no longer be serverless. Two always-on tasks (0.5 vCPU, 1 GB, Arm) cost about USD 32 a
month in Thailand. The load balancer costs USD 22, and two more endpoints (for pulling images from
ECR) USD 34. That adds **about USD 90 a month** to Prod. Keep Lambda unless the DEP-04 spike shows
cold starts that the SPEC's controls (section 8) cannot fix.

## 9. Today

The POC runs in Sydney on the Happy Path network, Monday to Friday 08:00–17:00 only (ADR-013). It
costs about **USD 20 a month**. The account currently seems covered by credits; confirm whether
credits will also cover Prod.

## 10. Not included

- Organization-wide services that GC's landing zone already provides (CloudTrail, GuardDuty,
  Security Hub, Config).
- Microsoft licences (Entra ID, External ID beyond its free allowance) and GitHub.
- People costs (development, support, operations), penetration tests and audits.
- Taxes and currency changes.

## 11. How to keep it within budget

- AWS Budgets per account, with alerts at 50%, 80% and 100% to the Tech Lead (DEP-03). Raise the
  budget at each phase change.
- A Cost Anomaly Detection monitor, plus the cost allocation tags `app`, `env`, `owner`,
  `cost-center` and `site` (from P4), which GC must activate.
- Review this file after the k6 load test (BC-35), 3 months after each phase change, and before
  buying the Savings Plan. Record each resource's real cost in [cost.md](cost.md).

Sources: AWS Price List API, `aws pricing get-products`, queried 2026-12-14 (prices); [Introducing Database Savings Plans](https://aws.amazon.com/blogs/aws/introducing-database-savings-plans-for-aws-databases/)
and [Aurora billing FAQ](https://docs.aws.amazon.com/rds/latest/auroraextendedcontent/aurora-faq-billing.html)
(up to 35% for Aurora, serverless included).
