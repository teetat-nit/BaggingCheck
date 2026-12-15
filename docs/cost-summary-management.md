# BagCheck: cloud cost summary for management

_December 2026 · Prepared by the BagCheck Tech Lead · Details: [cost-estimate.md](cost-estimate.md)_

## Decision requested

**Approve a cloud budget of up to USD 300 a month (about THB 10,200¹), or USD 3,600 a year**, for
BagCheck on AWS in the Thailand Region. This covers the pilot and the full factory rollout.

## What the budget buys

| Phase                      | Scope                                 | Expected monthly cost | Within USD 300? |
| -------------------------- | ------------------------------------- | --------------------: | :-------------: |
| Today: proof of concept    | Test system, office hours only        |                USD 20 |       Yes       |
| 1. Pilot                   | 1 line, 10–20 users, 100 Lots a day   |            USD 95–165 |       Yes       |
| 2. Factory rollout         | 4 Areas, ~200 users, 1,000 Lots a day |           USD 170–250 |       Yes       |
| Room to grow (same budget) | up to ~420 users, 2,100 Lots a day    |         up to USD 255 |       Yes       |

Each figure covers the live system plus the development and test systems. The ranges show the
plan with and without the cost savings that the next project stage must confirm.

## Why the cost is low

- **Pay per use, no licence per user.** The system runs on serverless AWS services, so the cost
  follows the number of Lots saved, not the number of users. Going from 100 to 200 users adds
  about USD 35 a month.
- **Systems switch off when nobody works.** The database pauses when idle. The development and
  test systems turn off at 17:00 and at weekends. The proof of concept already does this today.
- **Photos move to cheaper storage as they age.** Nothing is deleted.

## Controls that keep the bill within budget

- Automatic alerts to the Tech Lead at USD 150, 240 and 300 a month, plus alerts on any unusual
  jump in spending.
- Hard limits on database size and traffic, so a fault or an attack cannot run up the bill.
- A monthly review of the actual bill. Moving to a bigger setup is always a management decision.

## Future growth (separate approval when needed)

| Future phase                                         | Scope                                         | Suggested monthly budget |
| ---------------------------------------------------- | --------------------------------------------- | -----------------------: |
| 3. Enterprise: always on, standby, disaster recovery | Factory runs 24/7; backup copy in Singapore   |                  USD 525 |
| 4. All warehouses                                    | About 5 sites, ~600 users                     |                  USD 825 |
| 5. External access                                   | + 1,000 customers and stakeholders, read-only |                  USD 925 |

Phases 4 and 5 also need non-AWS work first: a PDPA review, data-sharing terms with customers, and
a security test before opening to the internet.

## Decisions and risks

| Item                                     | Owner        | Note                                                                              |
| ---------------------------------------- | ------------ | --------------------------------------------------------------------------------- |
| Monthly budget (this request)            | C-IT manager | USD 300 recommended                                                               |
| Use the Thailand Region                  | GC IT        | Today the account allows only Sydney, which costs 7–10% more                      |
| Storing photos (location, PDPA)          | Legal / GC   | Needed before real data; Thailand keeps data in-country                           |
| Separate AWS account for the live system | GC IT        | Recommended for security and cost tracking                                        |
| Volumes are estimates                    | Ops          | Re-check after the load test and after 3 months live; adjust the budget if needed |

¹ At a planning rate of 34 THB per USD. Prices: AWS list prices, December 2026, without VAT and
without any AWS credits.
