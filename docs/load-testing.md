# Load testing (BC-35)

The k6 suite in [loadtest/](../loadtest/) checks the SPEC section 8 targets at each growth
phase: POC, pilot, the 4-Area rollout, all factories and warehouses, and external users. It is
the "Performance" row of the SPEC section 11 test plan. Run it before UAT and again before each
phase grows.

## Why k6

- SPEC section 11 already names k6 for BC-35.
- Scripts are JavaScript, like the rest of the repo, and need no Python stack (Locust would).
- k6 is one Go binary with light virtual users, so one laptop can drive the P5 level (about
  25 API requests per second at peak).
- Thresholds return pass/fail as the exit code, so the same run can gate a pipeline in M7.
- Arrival-rate executors model an open system: saves keep arriving even when the API slows
  down, which is how a factory line behaves.
- It runs from the pinned `grafana/k6` Docker image, so there is nothing to install.

## What one run does

| Journey (scenario)              | Who                       | Steps                                                                                                                       |
| ------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `operator_save`                 | Operator                  | Look up a new Lot (404), take 5 photos, presign, PUT straight to S3 (3 in parallel), confirm, save version 1 (201)          |
| — update, 5% of saves           | Operator                  | Look up the Lot again, add one photo, save version 2 with a reason                                                          |
| — conflict, 2% of saves         | Operator                  | Save again based on version 0: must get 409 `VERSION_CONFLICT`, never a lost update                                         |
| `report_read`                   | Supervisor 70%, QA/CS 30% | Open a Lot, its history and version 1. Lots are picked at random from the preloaded volume (up to 1M+ rows)                 |
| `report_export`                 | QA/CS                     | Zip of a Lot that has real photos                                                                                           |
| `active_users`                  | Operator                  | Users with the app open: recent saves, then a Lot lookup, about every 30 s                                                  |
| `shift_start` (spike test only) | Operator                  | Everyone signs in within one minute (password hashing, database resume), then opens the home screen                         |
| `setup` (once per run)          | Operator, QA/CS           | Checks `/health`, finds how many Lots are preloaded, and saves one fixture Lot per Area with real photos (used for exports) |

Photos are synthetic: JPEG magic bytes and random filler of 400 KB (`PHOTO_KB`), unique per
photo. They pass the API's size, type, SHA-256 and magic-byte checks like real compressed photos.
Requests carry `x-correlation-id: lt-<run>-…`, so a run is easy to find in the API logs.

## Workload levels

Defined in [loadtest/workloads.json](../loadtest/workloads.json). The volumes match SPEC
section 8 and the phases in [cost-estimate.md](cost-estimate.md).

| Level     | Phase                                   | Areas | Lots/day | Active hours | Peak users | Preloaded Lots | Peak saves/h | Report reads/h | API req/s at peak |
| --------- | --------------------------------------- | ----: | -------: | -----------: | ---------: | -------------: | -----------: | -------------: | ----------------: |
| `poc`     | POC (ADR-013)                           |     4 |       50 |            9 |         10 |          4,000 |           17 |              8 |              ~0.8 |
| `pilot`   | P1: one line                            |     4 |      100 |            9 |         10 |           100k |           33 |             17 |              ~0.8 |
| `rollout` | P2–P3: 4 Areas, 2 shifts (SPEC target)  |     4 |    1,000 |           16 |        100 |             1M |          188 |             94 |                ~7 |
| `factory` | P4: all factories and warehouses, 24/7  |    12 |    3,000 |           24 |        300 |           3.3M |          375 |            188 |               ~21 |
| `future`  | P5: P4 + 1,000 external read-only users |    12 |    3,000 |           24 |        350 |           3.3M |          375 |            525 |               ~25 |

How the rates are derived: peak saves per hour = Lots per day ÷ active hours × peak factor (3:
saves bunch at the end of a batch and at shift change). Report reads = 0.5 per save, plus
external views spread over 12 daytime hours. Exports = 5% of saves. One save is 12 API calls
plus 5 S3 PUTs. The P4/P5 Area counts and volumes are placeholders until Ops gives the real
warehouse list: change the JSON, not the scripts.

## Test types

| Test         | Shape                                                                                     | Question it answers                                               | Default length |
| ------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------- |
| `smoke`      | Each journey once, including the update and the 409 race, with no pauses                  | Does the whole flow work on this target? Run before anything else | ~1 min         |
| `load`       | 2 min ramp, then the level's peak for `--duration`                                        | Do we meet SPEC section 8 at the expected peak?                   | 13 min         |
| `stress`     | Steps of 1×, 2×, 3× and 5× peak (`STEP_DURATION`, 3 min each)                             | Where does latency bend, and what fails first?                    | 17 min         |
| `spike`      | All peak users sign in within a minute, while saves run at 3× peak                        | Can the shift start (and a database resume) take the burst?       | 6 min          |
| `soak`       | Average traffic (peak ÷ 3) and half the users, for hours                                  | Leaks, connection-pool exhaustion, token renewal, log volume      | 2 h            |
| `breakpoint` | Saves and reads rise from 0 to `MAX_MULTIPLIER` (20×) peak; stops itself when a p95 fails | How far can this setup grow before it needs more capacity?        | up to 20 min   |

## Pass criteria (SPEC section 8, p95)

| Endpoint (`endpoint` tag)                           | Target       | Source                                                 |
| --------------------------------------------------- | ------------ | ------------------------------------------------------ |
| `lookup`: `GET /records/{lotNo}` (operator, warm)   | 300 ms       | SPEC                                                   |
| `presign`                                           | 200 ms       | SPEC                                                   |
| `save_version`: `POST /versions`                    | 500 ms       | SPEC                                                   |
| `report_record`, `report_history`, `report_version` | 500 ms       | SPEC: report search over 1M records                    |
| Upload of 5 photos: presign + S3 PUT + confirm      | 15 s         | SPEC (here on the test machine's network)              |
| `confirm`, `recent`                                 | 500 / 300 ms | working limit, no SPEC target                          |
| `export` (synchronous zip)                          | 10 s         | working limit                                          |
| `login`                                             | 1.5 s        | working limit (password hashing)                       |
| Failed requests (unexpected status)                 | < 1%         | 404 on a new Lot and the planned 409 count as expected |
| Checks                                              | > 99%        |                                                        |

Every run prints a table of these and saves it, with the raw k6 JSON, to `loadtest/results/`
(git-ignored). k6 exits non-zero when a threshold fails.

## How to run

Prerequisites: Docker running. Run `smoke` first on every new target.

### Local (functional check, not a capacity number)

```sh
pnpm stack:up                                    # API, web, PostgreSQL and S3 (AWS Emulator) in Docker
pnpm loadtest:seed -- --workload poc             # users lt.op.0001…, lt.sv.…, lt.qa.… and 1,000 Lots per Area
pnpm loadtest smoke -- --workload poc            # one of each journey
pnpm loadtest load -- --workload poc --duration 5m
```

k6 joins the emulator's network namespace, the same way the API does. So presigned URLs
(`https://127.0.0.1:9297`) work, and TLS is checked against the emulator's own CA. Local numbers
show regressions between commits, not what Lambda or Aurora can do. For a local 1M-record
report test, use `--workload rollout`; preloading takes several minutes.

### POC on AWS (ask first: it adds load and cost on a shared account)

```sh
pnpm poc:deploy -- --yes                         # once, so the image has the load-test seed script
pnpm loadtest:seed -- --workload poc --target poc --yes
export LOADTEST_PASSWORD=…                       # read it yourself from secret bagcheck-poc/seed-login
pnpm loadtest smoke -- --workload poc --target poc --yes
pnpm loadtest load  -- --workload poc --target poc --yes
```

The POC runs only 08:00–17:00 on weekdays (`pnpm poc:start` outside those hours). It is one
Fargate task and a `db.t4g.micro`. Use it to rehearse and to check the poc level, not to sign
off the rollout targets. Behind Zscaler, set `EXTRA_CA_CERT_FILE` as for `pnpm stack:up`.

### Dev / Test (M6–M7, BC-35)

```sh
pnpm loadtest load -- --workload rollout --target https://<test-api-host> --yes
```

The SPEC sign-off is `rollout` in Test with 1M preloaded records and 100 users. In M7, add a
pipeline job that seeds Test (`db:seed:loadtest` as a one-off task, like the POC) and runs
`smoke` after every deploy, plus `load` before each release. The runner refuses hosts that look
like Prod. Never run it against Prod: it writes Lots and users.

## Growing later

Nothing in the scripts is tied to one size. To plan for growth:

- **A new phase or site list:** add an entry to `workloads.json` (Areas, Lots per day, active
  hours, peak users, users per role, preloaded Lots), then seed and run with `--workload <name>`.
- **"What if volume doubles?":** `--scale 2` multiplies Lots per day, peak users, external views
  and the seeded user pools. Seed with the same `--scale` first.
- **One-off what-ifs:** any value can be overridden with an env var, for example
  `PEAK_USERS=500 LOTS_PER_DAY=8000 AREAS=20 pnpm loadtest stress`. Full list at the top of
  [tools/loadtest.mjs](../tools/loadtest.mjs) and in
  [loadtest/lib/config.js](../loadtest/lib/config.js).
- **Capacity from a breakpoint run:** the save rate when the first p95 failed, × active hours
  ÷ peak factor, is the most Lots per day this setup supports. Compare it with the next phase
  before buying capacity (ADR-000: cost first).
- **External users (P5):** today they are simulated with QA/CS users (read-only, all Areas).
  When the external role exists, add a pool and a journey limited to the Lots they may see.

## What to watch on AWS during a run

| Signal                                                    | Why                                                                     | Action if it trips                                                |
| --------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Aurora `ACUUtilization`, `DatabaseConnections`            | The 2 ACU ceiling in the USD 300 plan; about 50 connections from Lambda | Raise max ACU only with a cost check (SPEC section 9)             |
| Lambda `ConcurrentExecutions`, `Throttles`, init duration | Reserved concurrency 50; cold start target 1.5 s                        | Provisioned concurrency on a schedule, or Fargate (BC-72)         |
| API Gateway 429 (`RATE_LIMITED`)                          | Default route limit of 50 req/s and 100 burst (SPEC section 5)          | At about 5× rollout, P4 stress passes this: raise the limit in M6 |
| App 429 on presign                                        | 30 presigns per user per minute (SEC rule)                              | Expected only if think time is off (`THINK_SCALE=0`)              |
| S3 `5xxErrors`, PUT latency                               | Upload target of 15 s                                                   | Usually the test machine's network, not S3                        |

## Data and cost

- Load-test users and Lots are synthetic and stay in the target database: `LT-…` (saved by
  runs), `P{AREA}-…` (preloaded) and Areas `LT05`+ (levels above 4 Areas). Rows are append-only
  by design, so remove them by recreating the environment, not by deleting rows. On the POC:
  `node tools/poc-deploy.mjs reset-db --yes` drops the database and rebuilds it with the demo
  seed (the triggers stay on).
- Runs upload real objects: about 2 MB per save at 400 KB per photo. A 13-minute rollout `load`
  run saves about 40 Lots (~80 MB).
- On the POC, a `load` run adds API Gateway, Fargate and S3 requests worth cents, but the
  shared Happy Path load balancer carries the traffic. Tell its owners before a stress or
  breakpoint run.

## Not covered (yet)

- The 20 s "first request after the database paused" target needs a paused Aurora. Measure it
  in Test by running `smoke` after 30 minutes of idle time.
- Phone-side timing (compression, hashing, line Wi-Fi) is measured by CloudWatch RUM in the
  pilot (BC-26), not by k6.
- Entra ID sign-in (ADR-009) replaces local login later. The suite then needs test accounts and
  a token flow for that provider.
