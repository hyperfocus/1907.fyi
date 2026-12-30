# Notification processor

Cloud Run worker for 1907.fyi inbox and web-push reminders. Firebase project: `fyi-7fa4a`.

Architecture, IAM, cost, dry-run, and the gated deploy are in [docs/NOTIFICATIONS.md](../../docs/NOTIFICATIONS.md). Do not provision or deploy from this directory without Scott’s approval. Preview and pull-request workflows must not send real notifications.

The service uses Application Default Credentials. Do not bake a service-account JSON key into the image or the repository.

## Run locally

```bash
cd services/notifications
npm install
npm test
npm run build
NOTIFICATIONS_HTTP_MODE=combined NOTIFICATIONS_AUTH_MODE=test NOTIFICATIONS_TEST_SECRET=local-secret npm start
```

`GET /health` returns `{ ok, commit, revision, mode }`. Cloud Run does not forward `/healthz`. `POST /v1/tick` is the scheduler processing route on the private processor. `POST /v1/test-push` and Hosting `POST /notifications/v1/test-push` send one genuine FCM message to the authenticated member’s current enrolled device. Production splits those routes with `NOTIFICATIONS_HTTP_MODE=processor` and `NOTIFICATIONS_HTTP_MODE=member`. The mode is required and has no default: a missing or unknown value stops startup. `combined` serves both route sets and works only with `NOTIFICATIONS_AUTH_MODE=test` or `EMULATOR` outside production, so it does not start in the container image or on Cloud Run.

Set `PORT` when you need a port other than 8080. Point `FIRESTORE_EMULATOR_HOST` at the Firestore emulator if you do not want to touch the production project. Emulator mode initializes the Admin SDK without ADC.

## Auth

Production (`NOTIFICATIONS_AUTH_MODE` unset) requires `Authorization: Bearer` with a Google OIDC token for a `*.gserviceaccount.com` identity. Cloud Scheduler should mint that token. Set `NOTIFICATIONS_OIDC_AUDIENCE` to this service's URL and `NOTIFICATIONS_OIDC_EMAIL` to the scheduler service account. If either is missing, every tick is rejected.

`NOTIFICATIONS_AUTH_MODE=test` or `NOTIFICATIONS_AUTH_MODE=EMULATOR` accepts `X-Notification-Test-Secret` when it matches `NOTIFICATIONS_TEST_SECRET`. If the secret is unset, every tick is rejected. The service refuses to start in production with either value.

## Dry run and kill switch

Either the environment or `notificationOps/control` can stop delivery. They combine with OR: either source enables the flag, and clearing only one of them does not resume sending.

- `NOTIFICATIONS_DRY_RUN=true` or `dryRun: true` runs an isolated simulation. It writes `notificationDryRuns/*` and nothing else. Deployments keep dry run on until `NOTIFICATIONS_DRY_RUN` is the string `false`.
- `NOTIFICATIONS_KILL_SWITCH=true` or `killSwitch: true` returns before lease recovery, reconcile, or delivery. With dry run also on, nothing is written, not even simulation rows.

### How a dry run stays isolated

A dry tick runs the same pipeline as a live tick against a copy-on-write overlay (`src/overlay-db.ts`). The overlay can only read live Firestore. Every write lands in memory, so the simulation still exercises lease recovery, reconcile, cancellation, quiet hours, the election filter, retry on failure, and announcement fan-out. FCM is replaced by an adapter that throws, and the delivery code skips push sends when `dryRun` is set.

A dry tick never creates, changes, or deletes `reminderWork`, `announcementDispatch`, `notificationDeliveries`, inbox rows, devices, or `notificationOps/control`. It does not claim live work, recover live leases, or move live cursors. A live lease held by another worker is respected, and the simulation skips that row.

At the end of the tick, `src/dry-run.ts` writes only these documents:

| Document | Contents |
| --- | --- |
| `notificationDryRuns/{deliveryId}` | Simulated inbox or push row (`kind: delivery`, `status: dry_run` or `suppressed`). |
| `notificationDryRuns/reminderWork_{id}` | What the tick would do to that work row: `change` (`create`, `update`, `delete`), `liveStatus`, `simulatedStatus`, and the `simulated` document (for example, the quiet-hours `dueAt`). |
| `notificationDryRuns/announcementDispatch_{id}` | Simulated fan-out cursor and status. |
| `notificationDryRuns/control` | Dry-run reconcile cursors, `lastRunId`, `lastRunAt`, and `lastSummary`. |

Each dry tick starts again from live state for reminder work, so the same due item is simulated again until a live tick sends it. Reconcile cursors and announcement fan-out progress carry over between dry ticks through `notificationDryRuns/control` and the dispatch rows, so repeated dry ticks page through members as a live scheduler would. A stored dispatch simulation is ignored once the live dispatch row appears or its `updatedAt` changes. Dry-run rows never block a later live send.

`MAX_DELIVERIES_PER_TICK` (default 50), `MAX_RECONCILE_BATCH` (default 40), and `LEASE_SECONDS` (default 90) cap each tick. The control document can override the two batch sizes.

## What a tick does

A live tick does the following. A dry tick does the same steps inside the overlay described above.

1. Recover `reminderWork` rows stuck in `claimed` after the lease expires.
2. Reconcile (`src/reconcile.ts`) with cursors from `src/cursor.ts`. Each cursor is `{ seconds, nanoseconds, path, child }`: the raw Firestore timestamp (never rounded to milliseconds) plus the full document path.
   - High-water marks over registrations (`updatedAt`) and calendar bookmarks (`savedAt`) only move forward. While a backlog remains, the newest few rows are read too, so a new save is scheduled on the next tick.
   - Change watermarks over `calendarEvents`, `volunteerOpportunities`, and `notificationPreferences` re-reconcile only the dependents of a changed document, bounded per tick, with `child` as the sub-cursor.
   - A small repair sweep wraps around both collections to roll series bookmarks forward and fix anything missed.
   Reminder ids come from `reminderWorkDocumentId`. Quiet hours use `America/New_York`. A quiet-hours or retry `dueAt` in the future is left in place when the schedule itself did not change. Work writes are transactions and never overwrite a live claim.
3. Page pinned announcements by `publishAt` and document id (`announcementEnqueueCursor` on the control document). Dispatch rows are created in a transaction. Each tick claims one `announcementDispatch` row with a lease and reads at most one batch of users. It does not read the whole `users` collection every tick.
4. Transactionally claim due pending work, then reread the source. Volunteer notices need a confirmed registration. A reminder whose current start puts its offset in the future is rescheduled, not sent. Reminder delivery keys include the start minute, so a moved start gets its own reminder. Inbox delivery is deduped on `sent` and `suppressed`. Push sends claim `notificationDeliveries` before FCM, and the result is recorded only if the lease owner and attempt still match. The FCM payload is title, body, and href only, and only when `pushOptIn` is set.

Election-pattern title or body is suppressed and never written to an inbox. Invalid FCM tokens delete that device document. Tokens are not logged.

## Container

```bash
docker build -t notifications services/notifications
```

The runtime image installs production dependencies only and listens as the `node` user on port 8080.
