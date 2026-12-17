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
NOTIFICATIONS_AUTH_MODE=test NOTIFICATIONS_TEST_SECRET=local-secret npm start
```

`GET /healthz` returns 200. `POST /v1/tick` is the only processing route.

Set `PORT` when you need a port other than 8080. Point `FIRESTORE_EMULATOR_HOST` at the Firestore emulator if you do not want to touch the production project. Emulator mode initializes the Admin SDK without ADC.

## Auth

Production (`NOTIFICATIONS_AUTH_MODE` unset) requires `Authorization: Bearer` with a Google OIDC token for a `*.gserviceaccount.com` identity. Cloud Scheduler should mint that token. Set `NOTIFICATIONS_OIDC_AUDIENCE` to this service's URL and, optionally, `NOTIFICATIONS_OIDC_EMAIL` to the scheduler service account.

`NOTIFICATIONS_AUTH_MODE=test` or `NOTIFICATIONS_AUTH_MODE=EMULATOR` accepts `X-Notification-Test-Secret` when it matches `NOTIFICATIONS_TEST_SECRET`. If the secret is unset, every tick is rejected.

## Dry run and kill switch

Either the environment or `notificationOps/control` can stop delivery. They combine with OR: either source enables the flag, and clearing only one of them does not resume sending.

- `NOTIFICATIONS_DRY_RUN=true` or `dryRun: true` writes simulation rows to `notificationDryRuns` only. It does not write inbox rows or `notificationDeliveries`, and it does not call FCM. Claimed reminder work is released back to `pending` with the same `dueAt`, so a later live tick can deliver it. Announcement fanout stores `dryRunCursor` and `dryRunStatus` and does not advance the live dispatch cursor. Deployments keep dry run on until `NOTIFICATIONS_DRY_RUN` is the string `false`.
- `NOTIFICATIONS_KILL_SWITCH=true` or `killSwitch: true` returns before lease recovery, reconcile, or delivery.

`MAX_DELIVERIES_PER_TICK` (default 50), `MAX_RECONCILE_BATCH` (default 40), and `LEASE_SECONDS` (default 90) cap each tick. The control document can override the two batch sizes.

## What a tick does

1. Recover `reminderWork` rows stuck in `claimed` after the lease expires.
2. Page volunteer registrations and saved calendar items with a `${millis}|${path}` cursor so rows that share a timestamp are not skipped. Reminder ids come from `reminderWorkDocumentId`. Quiet hours use `America/New_York`. A quiet-hours or retry `dueAt` in the future is left in place when the schedule itself did not change.
3. Page pinned announcements by `publishAt` and document id (`announcementEnqueueCursor` on the control document). Each tick claims one `announcementDispatch` row with a lease and reads at most one batch of users. It does not read the whole `users` collection every tick.
4. Transactionally claim due pending work. Inbox delivery is deduped on `sent` and `suppressed`. Push sends claim `notificationDeliveries` before FCM and do not overwrite `sent`. The FCM payload is title, body, and href only, and only when `pushOptIn` is set.

Election-pattern title or body is suppressed and never written to an inbox. Invalid FCM tokens delete that device document. Tokens are not logged.

## Container

```bash
docker build -t notifications services/notifications
```

The runtime image installs production dependencies only and listens as the `node` user on port 8080.
