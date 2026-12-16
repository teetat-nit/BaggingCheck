# BagCheck: proposal to set up the AWS cloud budget

_December 2026 · Prepared by the BagCheck Tech Lead · Status: **for approval**_

Background figures: [cost-estimate.md](cost-estimate.md) (full estimate) and
[cost-summary-management.md](cost-summary-management.md) (one page).

## 1. Request

Approve, for the first 12 months of BagCheck on AWS:

1. A **monthly cloud budget of USD 300** (about THB 10,200¹) across all BagCheck environments, so
   **USD 3,600 a year** (about THB 122,400¹).
2. The **split per environment** in section 3, set up as AWS Budgets with automatic alerts.
3. The **rules for changing the budget** in section 6.

The expected spend is lower than the budget: about **USD 1,500–2,300 in year 1** (section 4).
The gap is the safety margin for estimate error and early growth.

## 2. What the money pays for

BagCheck stores the photo evidence for each bagged Lot. It runs on **serverless** AWS services in
the **Thailand Region** (`ap-southeast-7`), so the bill follows the number of Lots saved, not the
number of users, and there are no per-user licences.

| Environment | Purpose                                 | Running hours                                   |
| ----------- | --------------------------------------- | ----------------------------------------------- |
| Prod        | The live system used on the shop floor  | Whenever the lines run (2 shifts, 26 days)      |
| Dev         | Development and daily testing           | Mon–Fri 08:00–17:00 only, off at weekends       |
| Test        | SIT and UAT cycles before each release  | Created only for a test cycle, removed after it |
| POC (today) | Proof of concept, ends when Dev is live | Mon–Fri 08:00–17:00 only (already automated)    |

## 3. Budget per environment (monthly)

| Environment                    | Expected, pilot | Expected, factory rollout | **Budget (alert limit)** |
| ------------------------------ | --------------: | ------------------------: | -----------------------: |
| Prod                           |          USD 60 |               USD 135–145 |              **USD 200** |
| Dev                            |          USD 31 |                    USD 31 |               **USD 50** |
| Test (month with a test cycle) |          USD 32 |                    USD 32 |               **USD 50** |
| Test (month without a cycle)   |           USD 3 |                     USD 3 |      (within the USD 50) |
| **Total**                      |  **USD 95–125** |           **USD 170–210** |              **USD 300** |

- Pilot: 1 line, 10–20 users, 100 Lots a day. Factory rollout: 4 Areas, about 200 users, 1,000
  Lots a day.
- The same USD 300 still covers growth to about **2,100 Lots a day (about 420 users)** at the
  15% safety margin (cost-estimate section 1a, row B).
- These are the lean figures (cost-estimate section 1a, row B). The design exactly as written in
  the SPEC adds about USD 60–70 a month, still under USD 300.
- The POC (about USD 20 a month) runs inside the Dev line until it is removed.

## 4. Year-1 plan

| Months (indicative) | Stage                              | Expected per month | Expected for the stage |
| ------------------- | ---------------------------------- | -----------------: | ---------------------: |
| 1–3                 | Build: POC + Dev, first test cycle |          USD 55–90 |            USD 165–270 |
| 4–6                 | Pilot (P1)                         |         USD 95–165 |            USD 285–495 |
| 7–12                | Factory rollout (P2)               |        USD 170–250 |        USD 1,020–1,500 |
| **Year 1**          |                                    |                    |    **USD 1,470–2,265** |
| **Budget**          |                                    |        **USD 300** |          **USD 3,600** |

The higher figure in each range is the design as written in the SPEC. The lower one uses the two
savings in section 7 of the cost estimate (fewer private network endpoints, Test only during test
cycles), which the infrastructure stage (M6) must confirm.

## 5. How the budget is enforced in AWS

| Control                                      | Setting                                                                                            | Who is told                      |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------- |
| AWS Budgets, one per environment (section 3) | Monthly cost budget; alerts at **50%, 80% and 100%** of actual spend and at 100% forecast          | Tech Lead, C-IT manager          |
| AWS Budgets, BagCheck total                  | USD 300 a month, same alerts                                                                       | Tech Lead, C-IT manager, Finance |
| Cost Anomaly Detection                       | Daily check; alert when a day costs USD 10 or more above normal                                    | Tech Lead                        |
| Cost allocation tags                         | `app`, `env`, `owner`, `cost-center` on every resource; activated by GC IT                         | Used in the monthly report       |
| Hard limits in the system                    | Database maximum size, API request limits, log retention: a fault or attack cannot run up the bill | —                                |
| Office hours for Dev and Test                | Switched off at 17:00 and at weekends, automatically                                               | —                                |

AWS Budgets and Cost Anomaly Detection only alert; they never switch Prod off. Nobody gets an
automatic shutdown of the live system because of a cost alert. Only Dev and Test switch off on a
schedule.

## 6. Rules for changing the budget

| Event                                                                                                | Action                                              | Approved by           |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------------------- |
| 80% alert in a month                                                                                 | Tech Lead finds the cause within 2 working days     | —                     |
| 100% alert, or forecast over budget                                                                  | Tech Lead reports cause and fix to the C-IT manager | C-IT manager          |
| Spend above USD 255 for 2 months in a row (safety margin used up)                                    | Re-forecast; propose a fix or a higher budget       | C-IT manager          |
| Next phase: 24/7 with standby and backup in Singapore (P3), all warehouses (P4), external users (P5) | New proposal: about USD 525, 825 and 925 a month    | C-IT manager, Finance |
| Buying a 1-year Database Savings Plan (from P3)                                                      | Cost-benefit note with 3 months of real usage       | C-IT manager, Finance |
| Adding a paid service not in the estimate (e.g. AWS Business Support)                                | Note with cost and reason                           | C-IT manager          |

**Reviews:** the Tech Lead checks the bill each month against section 3 and shares a short note.
The estimate is re-checked after the load test, 3 months after go-live and before each phase
change.

## 7. Not in this budget

- Value-added tax (7%) and currency changes.
- Organization-wide services that GC's AWS landing zone already provides (CloudTrail, GuardDuty,
  Security Hub, Config).
- Microsoft licences, GitHub, people costs, penetration tests and audits.
- AWS credits: if the account receives credits, the bill is lower; the budget is set without them.

## 8. Decisions needed

| #   | Decision                                                          | Owner        | Recommendation                                       |
| --- | ----------------------------------------------------------------- | ------------ | ---------------------------------------------------- |
| 1   | Approve USD 300 a month (USD 3,600 for year 1)                    | C-IT manager | Approve                                              |
| 2   | Cost center to charge                                             | Finance      | —                                                    |
| 3   | Allow the Thailand Region in the AWS account (today: Sydney only) | GC IT        | Allow; Sydney costs 7–10% more and keeps data abroad |
| 4   | Separate AWS accounts for Prod and non-Prod                       | GC IT        | Yes, for security and clean cost reporting           |
| 5   | Who receives budget alerts                                        | C-IT manager | Tech Lead, C-IT manager; Finance on the total        |

## 9. Approval

| Role         | Name | Decision (approve / change) | Date |
| ------------ | ---- | --------------------------- | ---- |
| C-IT manager |      |                             |      |
| Finance      |      |                             |      |
| GC IT        |      |                             |      |

¹ At a planning rate of 34 THB per USD; Finance's rate replaces it. Prices are AWS list prices
from December 2026, without VAT.

---

## Appendix: setup checklist for GC IT and the Tech Lead

Done once after approval, in the AWS Billing and Cost Management console of each account (or the
management account). No account IDs or e-mail addresses are stored in this repository.

1. **Tags:** in _Cost allocation tags_, activate `app`, `env`, `owner` and `cost-center`. Tags show
   in reports about 24 hours later.
2. **Budgets:** in _Budgets_, create a monthly _Cost budget_ for each line in section 3, plus the
   BagCheck total. Filter each by the tag `app = bagcheck` and, per environment, `env`.
3. **Alerts:** on each budget add 4 alerts: actual 50%, 80%, 100% and forecasted 100%. Send them
   to the people in decision 5 (e-mail, or an SNS topic for Teams).
4. **Anomalies:** in _Cost Anomaly Detection_, create a monitor for the tag `app = bagcheck` with a
   daily alert when the impact is USD 10 or more.
5. **Check:** after one day, confirm the budgets show current spend and that a test alert arrives.

The same budget can be created from the command line (placeholders in angle brackets):

```sh
aws budgets create-budget --account-id <ACCOUNT_ID> \
  --budget '{"BudgetName":"bagcheck-prod","BudgetType":"COST","TimeUnit":"MONTHLY",
             "BudgetLimit":{"Amount":"200","Unit":"USD"},
             "CostFilters":{"TagKeyValue":["user:app$bagcheck","user:env$prod"]}}' \
  --notifications-with-subscribers '[
    {"Notification":{"NotificationType":"ACTUAL","ComparisonOperator":"GREATER_THAN","Threshold":80,"ThresholdType":"PERCENTAGE"},
     "Subscribers":[{"SubscriptionType":"EMAIL","Address":"<ALERT_EMAIL>"}]}]'
```

From M6 the budgets and the anomaly monitor are part of the CDK infrastructure code, so every new
environment gets them automatically.
