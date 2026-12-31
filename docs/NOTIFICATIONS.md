# Notifications

Optional inbox reminders and browser push for signed-in members. The public site stays a static Hosting site. This worker is not the page server and it is not Firebase App Hosting.

Scott approved the Firebase **Blaze** plan for this stack on project `fyi-7fa4a` (number `314903008502`). Approved products: Firebase Cloud Messaging, Cloud Run, Cloud Scheduler, Firestore, Artifact Registry, and the existing GitHub Actions Workload Identity Federation pattern. Target budget is about **$5 per month**. Hosting can keep the path in [DEPLOYMENT.md](DEPLOYMENT.md).

**Confirmed as of this increment:** Blaze is active, Firestore is in `nam5`, and the required Google Cloud APIs listed below are enabled. Production identities, WIF, Artifact Registry, both dry-run Cloud Run services, and paused `notifications-tick` now exist. `firebase.json` includes the two approved test-push rewrites. Live delivery and the Android acceptance push are still gated. See [Production activation](#production-activation-30-december-2026).

## Readiness status

**Completed in production (30 December 2026):**

- Runtime, deploy, and scheduler service accounts; WIF pool `github-actions-notifications`; Artifact Registry `notifications`; GitHub identity variables.
- Private processor `notifications` and member API `notifications-api`, both deployed in dry run from merge commit `e28cdb5` (PR #69). Only `notifications-scheduler` can invoke the processor.
- Unauthenticated invocation of `notifications-api` only, granted by the guarded setup script after Scott approved it.
- The `$23` monthly budget alert, confirmed on the billing account.
- Cloud Scheduler service agent `roles/iam.serviceAccountTokenCreator` on `notifications-scheduler` only. Without that binding, Scheduler accepted `RunJob` and never reached Cloud Run.
- One dry-run tick: `POST /v1/tick` HTTP 200, `dryRun: true`, `delivered: 0`, live `reminderWork` / inbox / `notificationDeliveries` unchanged, FCM not used.

**Still open:**

- Live delivery is off (`NOTIFICATIONS_DRY_RUN=true`) and `notifications-tick` is paused.
- The only enrolled production device is a Windows browser last seen 18 December 2026. Scott’s Android device is not enrolled. Account-level `pushOptIn` is not device enrollment.
- `NOTIFICATIONS_DEPLOY_ENABLED` is unset, so a later `main` push does not automatically deploy these services. Manual dispatch on `main` works.

**Requires Scott’s approval:**

- Merging the Hosting rewrite.
- Enabling live delivery (`NOTIFICATIONS_DRY_RUN=false`).
- Sending the genuine test push to Scott’s current Android device.
- Setting `NOTIFICATIONS_DEPLOY_ENABLED=true` for automatic deploys after qualifying `main` merges.

## Production investigation (29 December 2026)

Inspected live Google Cloud, GitHub, Hosting, and Firestore. A successful Hosting workflow is not evidence that a notification processor exists.

| Check | Production result |
| --- | --- |
| Cloud Run services | `mcp` and `mcp-auth` only. Service `notifications` is absent. |
| Cloud Scheduler | No jobs in `us-central1`. `notifications-tick` does not exist. |
| Service accounts | No `notifications-runtime`, `notifications-deploy`, or `notifications-scheduler`. |
| Workload Identity | Pools `github-actions`, `github-actions-mcp`, and `github-actions-firestore` only. `github-actions-notifications` is absent. |
| Artifact Registry | Repository `mcp` only. Repository `notifications` is absent. |
| GitHub notification gates | `NOTIFICATIONS_PRODUCTION_DEPLOY`, `NOTIFICATIONS_DEPLOY_ENABLED`, `GCP_NOTIFICATIONS_WORKLOAD_IDENTITY_PROVIDER`, and the notifications service-account variables are unset. |
| `PUBLIC_FIREBASE_VAPID_KEY` | Set. Production `messaging` script includes the public key. |
| `/firebase-sw-config.json` and `/sw.js` | Both served. The worker imports Firebase Messaging and listens for `1907:FCM_CONFIG`. |
| `notificationOps/control` | Missing. |
| `reminderWork`, `notificationDeliveries`, `notificationDryRuns`, `announcementDispatch` | Empty. |
| Privileged account preferences | Master notifications on, push opt-in on, quiet hours off. Preferences last written 18 December 2026. |
| Device enrollment | One enabled Windows device with a stored registration, last seen 18 December 2026. Token value was not recorded here. |
| Inbox | Empty for that account. |

Rechecked later on 29 December 2026: Cloud Run still has only `mcp` and `mcp-auth`; Scheduler has no jobs; no `notifications-*` service accounts; no `github-actions-notifications` pool; Artifact Registry has only `mcp`. Notification identity and gate variables remain unset except the already published `PUBLIC_FIREBASE_VAPID_KEY`. Live `firebase.json` still has no Cloud Run rewrite.

**Root cause:** Scott has never received a 1907.fyi notification because the delivery worker was never provisioned. The website can save preferences and register a browser, but nothing writes inbox rows or calls Firebase Cloud Messaging. Hosting deploys, including the 28 December 2026 release after PR #67, do not create or update this missing Cloud Run service.

Do not send a production acceptance push until Scott provisions the stack, completes a dry-run tick, and approves live delivery. The acceptance test below is limited to Scott’s enrolled device.

Automated contributors must not run `scripts/setup-notifications-wif.ps1`, create service accounts, or deploy Cloud Run. Scott retains provisioning approval.

## Production activation (30 December 2026)

Scott approved production provisioning after PR #68 merged as `56c3505`. The processor is deployed in dry run. Live member delivery is still off.

| Check | Production result |
| --- | --- |
| Cloud Run `notifications` | Ready. Revision `notifications-00002-jlp`. Image commit `56c3505fadff11ab194b70787fe387c03c236c0a`. Dry run on. Private. |
| Authenticated `GET /health` | `{ ok: true, commit: 56c3505..., revision: notifications-00002-jlp }` |
| Unauthenticated `/health` and `/v1/tick` | HTTP 403 |
| Cloud Scheduler `notifications-tick` | Created, paused. After Token Creator was granted, one resume/run/pause produced `POST /v1/tick` HTTP 200 from `Google-Cloud-Scheduler` in 2.75s. |
| Dry-run Firestore | `notificationDryRuns/control` last run `2026-12-30T01:39:19Z`, `ok: true`, `dryRun: true`, `delivered: 0`. Live `reminderWork`, inbox, and `notificationDeliveries` stayed empty. `notificationOps/control` is still absent, so dry run is coming from the environment. |
| Hosting rewrite | Not applied. Test-push path on `https://1907.fyi` is still 404. |
| Device enrollment | One enabled Windows device, last seen 18 December 2026. Token value was not recorded. Account `pushOptIn` is true. No Android enrollment. |
| Inbox | Empty. |
| Live delivery | Off. Scheduler paused. |
| Recheck 30 December 2026 02:16 UTC | Authenticated `GET /health` still reports commit `56c3505` and revision `notifications-00002-jlp`. Unauthenticated `/health` and `/v1/tick` remain 403. Processor IAM is scheduler invoker only. Composite and field indexes used by the processor are READY. Resume/run/pause produced `POST /v1/tick` HTTP 200 from `Google-Cloud-Scheduler` in 4.11s. `notificationDryRuns/control` last run `2026-12-30T02:16:02Z`, `dryRun: true`, `delivered: 0`. Live `reminderWork`, inbox, and `notificationDeliveries` stayed empty. No Cloud Run error logs. Hosting test-push remains 404. `notifications-api` is not deployed yet. |

### Split-service deployment (30 December 2026, 16:26 UTC)

Scott approved the dry-run deploy and public invocation of the member API after PR #69 merged as `e28cdb5`. This table supersedes the earlier rows where they differ.

| Check | Production result |
| --- | --- |
| Deploy | [Firebase Notifications run 52791114074](https://github.com/hyperfocus/1907.fyi/actions/runs/52791114074), report `completed`, dry run on. |
| Image | Both services run `processor@sha256:1e4eb6eecb8a8c05079aa3fc5eb0847493b77873e3da68f36a96c3b47c92b207`, commit `e28cdb59d25ef6ee0d9c853caab488ef843ab1ac`. |
| `notifications` | Revision `notifications-00004-rdf`, mode `processor`. Invoker is `notifications-scheduler` only. Unauthenticated `/health` and `/v1/tick` return 403. Test-push paths return 404. |
| `notifications-api` | Revision `notifications-api-00001-fml`, mode `member`. Created private, then made public by `-AllowMemberApiPublicInvoker` after the `-WhatIf` check passed. All `/v1/tick` paths return 404. Unauthenticated test-push returns 401. |
| Scheduler OIDC | One resume/run/pause at 16:28 UTC: `POST /v1/tick` HTTP 200 from `Google-Cloud-Scheduler` in 2.62s, `dryRun: true`, `delivered: 0`. A project administrator’s identity token was rejected with 401. The job is paused. |
| Firestore | All 52 declared composite indexes and the field overrides are READY. `reminderWork`, `announcementDispatch`, inbox, and `notificationDeliveries` are empty. |
| Budget | Cloud Billing Budget API enabled. “$23 Monthly Budget Alert” already existed and covers the whole billing account, with alerts at 50%, 90%, 100%, and 150%. |

Rollback remains the kill switch, pause, and previous Cloud Run revision in [Rollback and emergency disable](#rollback-and-emergency-disable). Subsequent processor deploys still require `NOTIFICATIONS_PRODUCTION_DEPLOY=true` and either a manual `main` dispatch or `NOTIFICATIONS_DEPLOY_ENABLED=true`. Hosting deploys do not update Cloud Run.

## Region

Firestore for this project is in `nam5` (United States multi-region). Cloud Run, Artifact Registry, and Cloud Scheduler are regional services. This stack uses **us-central1**.

`nam5` places data in the United States. **us-central1** is a Tier 1 Cloud Run region inside that footprint and is the recorded choice for the notification worker. Do not deploy the processor outside the United States.

## Architecture

```text
Cloud Scheduler (us-central1, every 5 minutes, UTC)
  -- OIDC as notifications-scheduler -->
Cloud Run service "notifications" (private, NOTIFICATIONS_HTTP_MODE=processor)
  -- Admin SDK as notifications-runtime -->
Firestore nam5
  reads registrations, savedItems, preferences, announcements
  writes reminderWork, inbox rows, notificationDeliveries, notificationOps
  -- when pushOptIn and not dry-run -->
Firebase Cloud Messaging --> the member's existing service worker

Browser on 1907.fyi
  -- Firebase ID token -->
Firebase Hosting rewrite /notifications/v1/test-push/
  -- unauthenticated Cloud Run invoke, required by Hosting -->
Cloud Run service "notifications-api" (NOTIFICATIONS_HTTP_MODE=member)
  -- verifies Firebase ID token, device ownership, origin, rate limit, request id -->
current enrolled device only
```

- The private processor serves `GET /health` and scheduler-only `POST /v1/tick`. It returns 404 for member test-push paths. `NOTIFICATIONS_HTTP_MODE=processor`.
- The member API serves `GET /health` and `POST /v1/test-push` plus the Hosting paths `POST /notifications/v1/test-push` and `POST /notifications/v1/test-push/`. It returns 404 for `/v1/tick`. `NOTIFICATIONS_HTTP_MODE=member`. The same container image runs both services.
- The service mode has no default. A missing, misspelled, or unknown `NOTIFICATIONS_HTTP_MODE` stops startup, so Cloud Run rejects the revision. `combined` serves both route sets and starts only with `NOTIFICATIONS_AUTH_MODE=test` or `EMULATOR` outside production. The container image (`NODE_ENV=production`) and Cloud Run (`K_SERVICE`, `K_REVISION`) count as production, where test authentication also stops startup.
- `GET /health` returns `{ ok, commit, revision, mode }` with no secrets. Cloud Run does not forward `/healthz` to the container. Scheduler remains the only caller of `/v1/tick`.
- Official Firebase Hosting Cloud Run rewrites require ingress `all` and unauthenticated invocations. Hosting does not mint a Google identity token for the rewrite. The expected Hosting service agent `service-314903008502@gcp-sa-firebasehosting.iam.gserviceaccount.com` does not exist in `fyi-7fa4a`, and `firebasehosting.googleapis.com` is not a service-identity producer. A load balancer, IAP, or API Gateway would add infrastructure and cost that this project has not approved. Making the processor itself public would expose `/v1/tick` at Cloud Run IAM.
- The selected design keeps the processor private and puts Hosting in front of `notifications-api` only. Cloud Run IAM on that member service is public because Hosting requires it. Application security still requires a verified Firebase ID token, production origin, device ownership, a one-time request id, a 60-second interval, and a daily cap. Preview origins are refused. Dry run and the kill switch still refuse a real push. `/v1/tick` is not rewritten and is not served by the member API.
- The prepared Hosting rewrite in `scripts/notifications-hosting-rewrites.json` targets only those two test-push paths on `notifications-api` in `us-central1`. Live `firebase.json` must not include the rewrite until that service exists, because Hosting preview and production deploy fail if the Cloud Run service is missing.
- The browser sends the Firebase ID token in `Authorization` and `X-1907-Firebase-Authorization`, plus a `requestId`. The service prefers the dedicated header, then `X-Forwarded-Authorization`, then `Authorization` unless that value is a Google identity token.
- Production auth is a Google OIDC bearer token for a `*.gserviceaccount.com` identity. Set `NOTIFICATIONS_OIDC_AUDIENCE` to the Cloud Run service URL and `NOTIFICATIONS_OIDC_EMAIL` to `notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com`. Both are required. If either is missing, every tick is rejected with 401.
- The runtime uses Application Default Credentials. Do not put a service-account JSON key in the image, the repository, or GitHub.
- Each tick is capped (`MAX_DELIVERIES_PER_TICK` default 50, `MAX_RECONCILE_BATCH` default 40, `LEASE_SECONDS` default 90). A claimed row carries an expiring lease so a second worker cannot send it.
- Announcement `status` is not rewritten here. Publishing and expiry stay a read-time check. See [ARCHITECTURE.md](ARCHITECTURE.md).

### What a tick does

1. Read `notificationOps/control`. If the kill switch is on, return before lease recovery, reconcile, or delivery.
2. Return expired `reminderWork` leases to `pending`.
3. Reconcile with the cursors stored on the control document (see [Reconcile cursors](#reconcile-cursors)): rows past the high-water marks on volunteer `registrations` and calendar `savedItems`, dependents of changed `calendarEvents`, `volunteerOpportunities`, and `notificationPreferences`, and a few rows of the repair sweep.
4. Create or refresh `reminderWork` from those rows in transactions. Skip the write when the pending row is already current, and never overwrite a row another worker holds a live lease on.
5. Ensure each visible pinned announcement has one `announcementDispatch/{id}` row (created in a transaction). Each tick pages at most one announcement and at most one batch of users.
6. Claim due `pending` work, recheck the source and the current start, and deliver an inbox row plus, when `pushOptIn` is set, an FCM notification. The FCM payload is title, body, and a same-origin `href` only.

## Data model

Browser security rules are in `firestore.rules`. The Cloud Run service uses the Admin SDK and bypasses those rules. That bypass is why the runtime service account stays least-privilege and why clients are denied on the queue.

| Path | Client rules | Purpose |
| --- | --- | --- |
| `users/{uid}/notificationPreferences/settings` | Owner read/write. No admin inheritance. No delete. | Master switch, category switches, quiet hours, `pushOptIn`. Time zone is always `America/New_York`. |
| `users/{uid}/notificationDevices/{id}` | Owner only. Document id is the first 40 hex characters of the token fingerprint. | FCM registration token, fingerprint, opaque `deliveryAuth`, label, platform, timestamps. Never log the token. |
| `users/{uid}/notifications/{id}` | Owner read. Owner may set `readAt` or `dismissedAt` only. **Create is false.** | Inbox history. |
| `reminderWork/{id}` | **All client read/write denied.** | Delivery jobs. |
| `notificationDeliveries/{id}` | **All client read/write denied.** | Live per-channel attempt log (`inbox` or `push`: `sent`, `failed`, `suppressed`, `claimed`). |
| `notificationDryRuns/{id}` | **All client read/write denied.** | Simulation-only rows from dry-run ticks. Never blocks a later live send. |
| `notificationOps/control` | **All client read/write denied.** | Kill switch, dry run, batch caps, reconcile cursors (`{ seconds, nanoseconds, path, child }` maps). |
| `announcementDispatch/{announcementId}` | **All client read/write denied.** | Pinned-announcement fan-out cursor, dry-run cursor, and short-lived claim lease. |
| `notificationTestLimits/{uid}` | **All client read/write denied.** | Per-account rate limit for current-device test pushes. |

`reminderWork` document id (deterministic, from `reminderWorkDocumentId`):

```text
{uid}_{type}_{sourceId}[_{occurrenceId}][_{offset}]
```

Types: `volunteer_reminder`, `event_reminder`, `important_announcement`, `volunteer_cancellation`, `event_cancellation`, `schedule_change`, `volunteer_hours_report`, `calendar_draft_review`, `volunteer_draft_review`, `device_test`.

Categories: `volunteerCommitments`, `savedCalendarEvents`, `importantAnnouncements`, `volunteerCancellations`, `savedEventCancellations`, `materialScheduleChanges`, `volunteerHoursReporting` (milestone 4B; off by default, and optional in stored preferences so documents saved before it remain valid and read as off), `calendarDraftReviews` and `volunteerDraftReviews` (off by default, optional in older preference documents, and shown only to authorized reviewers), `deviceTest` (internal; used by the current-device test).

Timed offsets, at most four per category: `15m`, `30m`, `1h`, `2h`, `1d`, `2d`, `1w`. Defaults are `1d` and `1h` for volunteer commitments, and `1d` and `2h` for saved calendar events.

Statuses: `pending`, `claimed`, `done`, `cancelled`.

## How `reminderWork` is created

Clients cannot create jobs. `match /reminderWork/{workId}` is `allow read, write: if false`. Inbox creates are also `allow create: if false`.

Administrative review notices use the same queue. A new calendar draft notifies `event-publisher` and `administrator` accounts that enabled `calendarDraftReviews`. A new volunteer draft notifies `volunteer-organizer` and `administrator` accounts that enabled `volunteerDraftReviews`. The work id is `{uid}_{type}_{sourceId}`, so a later tick does not send a second notice for the same draft. Delivery re-reads the reviewer’s current role and the draft status. Members never receive unpublished titles.

The Cloud Run reconciler creates jobs:

- **Volunteer commitments.** Each tick reads up to `maxReconcileBatch` registration documents past the `updatedAt` high-water mark. A confirmed registration on an `open` or `filled` opportunity with a known future start becomes one pending row per enabled offset. Cancelled registrations, demonstrations, drafts, and past starts cancel open reminder rows. A cancelled opportunity can enqueue one `volunteer_cancellation` row for a member who is still confirmed, when that category is enabled.
- **Volunteer hours note (milestone 4B).** Each registration visit also decides one `volunteer_hours_report` row (`{uid}_volunteer_hours_report_{opportunityId}`, no offset). It is pending only when the date has started, the registration is `confirmed`, the opportunity is `open`, `filled` or `completed` and not a demonstration or election-pattern copy, the member's `volunteerHoursReporting` category is on, and `volunteerOpportunities/{id}/attendance/{uid}` says `attended` with an `updatedAt` in the last 7 days. Otherwise any open row is cancelled. A further high-water scan over `attendance` (collection group, `updatedAt`) re-reconciles the registration whenever an organizer records or corrects attendance. A done row stays done, so a member gets the note at most once per date, even if attendance is changed and changed back. Delivery rereads the attendance, registration and opportunity, honors quiet hours and push opt-in like every notice, and says only "Thanks for helping with [activity]. If this activity can be reported, you can record the hours you worked with Moose International. Whether it counts, and which activity type applies, may need confirmation.", linking to `/volunteer/mine/?report={id}`. Attendance does not establish that an activity qualifies for official reporting, so the note never says it does, never names an activity type, never says hours were recorded or submitted, and there are no repeats or deadline reminders. The category is off unless the member turns it on, so preference documents saved before it existed, and members with no preferences, get nothing. Turning it on does not turn on push. The kill switch and dry-run controls apply to it like every notice (`services/notifications/src/hours-report.test.ts`).
- **Saved calendar events.** The same tick reads up to `maxReconcileBatch` `savedItems` with `type == calendar` past the `savedAt` high-water mark. Published future events become `event_reminder` rows. Cancellations and material start moves (one minute or more) follow the member's category switches. A series bookmark moving on to its next date is not a schedule change.
- **Source and preference changes.** An edit to a calendar event or volunteer opportunity, or to a member's preferences, re-reconciles only the bookmarks and registrations that depend on it, on the next tick.
- **Pinned announcements.** Reconcile writes `announcementDispatch/{id}` once, when the announcement is pinned, `published`, and inside its visibility window. Fan-out then reads users in document-id order. Members inside quiet hours get one `important_announcement` `reminderWork` row due at the end of quiet hours. Everyone else is delivered on that pass. The dispatch row is marked `done` when the page is short, and it is not walked again.
- **Preferences.** Missing preferences mean the defaults (master on, push off, quiet hours off, timed categories on). `masterEnabled: false` or a disabled category cancels open work for that category instead of enqueueing it.
- **Election filter.** Title, body, and source text that match the site's election-content check are suppressed. The processor does not write an inbox row and does not call FCM for that item. This is the permanent election editorial policy. It does not publish candidate, campaign, nomination, schedule, open-position, or result material.

Upserts do not rewrite a pending row whose due time, title hint, and href are unchanged.

### Reconcile cursors

Cursors live on `notificationOps/control` (dry runs keep their own copy in `notificationDryRuns/control`). Each one is a map:

```text
{ seconds, nanoseconds, path, child }
```

`seconds` and `nanoseconds` are the raw Firestore timestamp of the last row read. They are never rounded through milliseconds, so two rows that differ below a millisecond are neither revisited nor skipped at a page boundary. `path` is the full document path, which breaks ties between rows with the same timestamp. `child` is the last dependent path while one changed document fans out over more than one tick. Pre-release `${millis}|${path}` strings are still read, as a lower bound.

| Field | Scan | Resets? |
| --- | --- | --- |
| `registrationsCursor` | `registrations` (collection group) by `updatedAt`, path | Never. A short or empty page leaves it in place. |
| `savedItemsCursor` | `savedItems` (collection group, `type == calendar`) by `savedAt`, path | Never. |
| `attendanceCursor` | `attendance` (collection group) by `updatedAt`, path; up to S rows per tick | Never. |
| `calendarEventsCursor` | `calendarEvents` by `updatedAt`, id; `child` pages that event's bookmarks | Never. Starts at the first tick's time. |
| `volunteerOpportunitiesCursor` | `volunteerOpportunities` by `updatedAt`, id; `child` pages that opportunity's registrations | Never. Starts at the first tick's time. |
| `preferencesCursor` | `notificationPreferences` (collection group) by `updatedAt`, path; `child` pages that member's bookmarks, then registrations | Never. Starts at the first tick's time. |
| `registrationsRepairCursor`, `savedItemsRepairCursor` | Same order as the high-water scans | Yes. A short page wraps to the start. |
| `announcementEnqueueCursor` | Pinned `announcements` by `publishAt`, id | Yes. The pinned set is small, and an announcement pinned later or scheduled ahead must still be found. |

Per tick, with `maxReconcileBatch` = B (default 40) and a small batch S = ceil(B / 8) (default 5):

- **High-water marks.** Up to B rows per collection group. After catch-up, a tick reads only rows written since the last tick. While a backlog remains (a full page), the newest S rows are read too, so a registration or bookmark saved during catch-up is scheduled on the next tick rather than after the backlog.
- **Change watermarks.** Up to S changed documents per source, and at most B dependent rows in total across calendar events, volunteer opportunities, and preferences. A member registering bumps the opportunity's `updatedAt`, so that opportunity's registrations are rechecked once.
- **Repair sweep.** S registrations and S bookmarks. It rolls series bookmarks on to their next occurrence and repairs anything the watermarks missed (for example, a write whose server timestamp became visible after a later one).

`firestore.rules` requires `request.time` for `updatedAt` on registrations, opportunities, and preferences, and for `savedAt` on bookmarks. The calendar editor writes `serverTimestamp()` for `calendarEvents.updatedAt`, but rules only require a timestamp there, so an out-of-order edit made outside the site is picked up by the repair sweep rather than the watermark.

## Quiet hours

Quiet hours are evaluated in `America/New_York`, including daylight-saving changes. They are off until the member turns them on. The stored default window is 21:00–07:00 (`startMinute` 1260, `endMinute` 420), which wraps past midnight because the end is earlier than the start.

A notice that comes due inside the window is not dropped. `dueAt` moves to the next time outside the window, and a later tick delivers it. Push and inbox use the same clock.

## Web push and VAPID

The site has one service worker, `public/sw.js`, at `CACHE_VERSION` **v5**. Firebase compat scripts load during worker evaluation. Messaging initializes from `/firebase-sw-config.json` on activate (and from `1907:FCM_CONFIG` when a tab is open). The `push` listener is the single display path for every incoming event — including the first push on a restarted worker before Messaging finishes initializing — and dedupes if `onBackgroundMessage` also fires on a warm worker. Notification click handling and offline caching stay on this single worker. Do not register a second service worker. Document navigations stay network-first. Foreground messages are handled site-wide from `BaseLayout` (not only on the settings page).

**Notification images.** `icon` is the color app icon, `/icons/icon-192.png`. `badge` is `/icons/notification-badge-96.png`, a white silhouette of the pines on a transparent background. Chrome on Android paints the badge solid white, so a badge with a background shows as a blank tile. Keep `icon` set: without it, Chrome draws a letter tile. The site cannot hide either position, and some Android versions show the app’s own icon in place of the badge.

The public Web Push certificate (VAPID **public** key) is the GitHub Actions repository **variable** `PUBLIC_FIREBASE_VAPID_KEY`. CI forwards it into `verify.yml` (and therefore Hosting builds) the same way as the other `PUBLIC_FIREBASE_*` values so production and preview shells can call `getToken`. It is public client configuration.

The matching **private** Web Push key stays only in Firebase (Project settings → Cloud Messaging → Web configuration). Never commit it, never store it as a GitHub secret or variable, never pass it into a workflow input, and never bake it into the browser build or the Cloud Run image.

The browser calls `getToken` with that public key and the existing service-worker registration. The token is written to `notificationDevices` for the signed-in user together with an opaque `deliveryAuth` secret. FCM data payloads include that secret (never a uid). The service worker and foreground handler display a message only when it matches the locally enrolled value in IndexedDB. Logout and account replacement clear that local authorization immediately. An invalid FCM token deletes that device document. Tokens are not logged.

Push is off until `pushOptIn` is true. Inbox delivery can still run when push is off, unless the master switch or the category is off.

## Cloud Run shape

Source of truth for the limits: `services/notifications/cloudrun.yaml`. The gated workflow must deploy the same limits.

| Setting | Value |
| --- | --- |
| Region | `us-central1` |
| Min instances | 0 |
| Max instances | 2 |
| CPU | 1 |
| Memory | 512Mi |
| Billing | Request-based (CPU allocated during the request; `--cpu-throttling`) |
| Timeout | 60 seconds |
| Concurrency | 4 |
| Ingress | `all`, so Cloud Scheduler can reach the URL |
| Invoker | Processor `notifications`: `notifications-scheduler` only. `allUsers` is never granted. Member API `notifications-api`: unauthenticated Cloud Run invoke after Scott approves `-AllowMemberApiPublicInvoker`, because Hosting rewrites cannot pass IAM tokens. Application auth still requires a Firebase ID token. Tick authorization still requires the scheduler OIDC token. |
| Port | 8080 |

Min instances stay at 0. A minimum of 1 would bill an idle instance and can pass the monthly target by itself. The 60-second timeout is a cap. A healthy tick is a few seconds. A tick that runs for the full timeout on every schedule blows the budget (see below).

Ingress is `all` because Cloud Scheduler is not inside the project's VPC. The service still rejects unauthenticated calls.

## Schedule

`notifications-tick` in `us-central1`:

- Cron `*/5 * * * *`, time zone `Etc/UTC` (8,640 runs in a 30-day month)
- `POST {service-url}/v1/tick` with body `{}`
- OIDC as `notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com`
- Audience: the Cloud Run service URL
- Attempt deadline 60 seconds, max retry attempts 0

UTC avoids a skipped or doubled hour at a daylight-saving change. Quiet hours still use `America/New_York` inside the processor.

The smallest member offset is 15 minutes, so a 5-minute tick is enough. Do not move this job to every minute without redoing the cost estimate. Five times the ticks is about five times the Firestore reads.

The setup script creates this job **paused** when it creates it for the first time. A later run updates the target and does not resume a paused job. `gcloud scheduler jobs run` fails while the job is `PAUSED`. For one dry-run tick, resume the job, run it, inspect Cloud Run, then pause it again. Scott resumes it permanently only after a dry-run review.

## Kill switch

Either source turns processing off. They combine with OR. Clearing only one of them does not resume sending.

- Environment `NOTIFICATIONS_KILL_SWITCH=true` (values `1`, `true`, or `yes`)
- `notificationOps/control` field `killSwitch: true`

When the switch is on, the tick returns before lease recovery, reconcile, and delivery. Scheduler can still wake Cloud Run for a short request. Pause the scheduler job to stop that wake-up as well.

The fastest stop that does not need a new revision is the control document (Console or Admin SDK — clients cannot write it). Then set the environment variable so a new revision cannot come back on if the document is edited, and pause the scheduler job.

CI sets `NOTIFICATIONS_KILL_SWITCH=true` on the service only when the repository variable `NOTIFICATIONS_KILL_SWITCH` is the string `true`. CI does not set it back to `false`. Clearing an emergency environment variable is a console step.

## Dry run

Either source turns dry run on. They also combine with OR.

- Environment `NOTIFICATIONS_DRY_RUN=true`
- `notificationOps/control` field `dryRun: true`

Dry run runs the same pipeline against an in-memory copy-on-write overlay. It reads live preferences, sources, devices, and queue state. It does **not** create, modify, or delete any live operational records:

- Writes only `notificationDryRuns/*` (simulated deliveries, simulated `reminderWork` / `announcementDispatch` changes, and dry-run cursors).
- Does not touch live `reminderWork`, `announcementDispatch`, `notificationDeliveries`, inbox rows, or `notificationOps/control` cursors.
- FCM is never called (the dry path never receives a real FCM adapter).
- Live delivery after dry run is unaffected; dry-run rows never suppress a later real send.

Dry run is not the kill switch. Use the kill switch to stop processing. Use dry run to exercise the pipeline without member-visible delivery. The emergency kill switch and default dry-run deploy stay in place.

The deploy workflow defaults dry run to **true** when `NOTIFICATIONS_DRY_RUN` is unset. Scott sets that variable to the string `false` only after a reviewed dry-run tick.

Local and emulator runs use `NOTIFICATIONS_AUTH_MODE=test` or `EMULATOR` and header `X-Notification-Test-Secret`. Set `NOTIFICATIONS_HTTP_MODE` as well; local runs normally use `combined`. Production must leave `NOTIFICATIONS_AUTH_MODE` unset, and the service refuses to start in production when it is `test` or `EMULATOR`. A missing test secret fails closed.

## Cost estimate

Planning estimate for a 30-day month. Recheck the Cloud Billing report after the first real month. Prices used are public list prices for Blaze / Tier 1 request-based Cloud Run and Firestore standard edition in a United States multi-region:

- Firestore reads $0.06 / 100,000; writes $0.18 / 100,000
- Blaze daily free tier still applies: 50,000 reads, 20,000 writes, 20,000 deletes, 1 GiB stored
- Cloud Run request-based: $0.000024 / vCPU-second, $0.0000025 / GiB-second, $0.40 / million requests, with a monthly free allotment of 180,000 vCPU-seconds, 360,000 GiB-seconds, and 2 million requests
- Cloud Scheduler: $0.10 per job per month, first 3 jobs included
- FCM HTTP v1 standard messages: no per-message fee
- Artifact Registry: $0.10 / GB-month after 0.5 GB

Assumptions:

- Scheduler every 5 minutes (8,640 ticks a month, 288 a day)
- About one volunteer registration and two calendar bookmarks per member: 200 registrations and 400 bookmarks at 200 users, 2,000 and 4,000 at 2,000 users
- About 10 document reads per reconciled row: the row, preferences, the source record, and the seven per-offset `reminderWork` rows. Unchanged rows are not rewritten and do not open a transaction
- A Firestore query that returns nothing still bills one read
- Default batch caps (B = 40, S = 5)

**Steady state, every tick, regardless of headcount** (after the one-time catch-up below):

| Read | Per tick |
| --- | --- |
| Control document, lease-recovery query, due-work query | 3 |
| Empty high-water queries (registrations, bookmarks) | 2 |
| Empty change queries (calendar events, opportunities, preferences) | 3 |
| Pinned announcements and their dispatch rows (about 3 pinned) | ~6 |
| Dispatch lease-recovery and paging queries | 2 |
| Repair sweep: 5 registrations + 5 bookmarks, about 10 reads each | ~100 |
| **Total** | **~116** |

That is about **33,000 reads a day (1.0 million a month)**, inside the 50,000-a-day free tier. The old design re-read 40 registrations and 40 bookmarks of history on every tick (about 970 reads a tick, 8.4 million a month, about $4.13).

**Event-driven reads, per month:**

| Source | 200 users | 2,000 users |
| --- | --- | --- |
| New or changed registrations, bookmarks, and preferences (10 reads each) | ~600 changes, 6,000 | ~6,000 changes, 60,000 |
| Registrations recheck the opportunity's other registrations (~10 × 10 reads) | ~150, 15,000 | ~1,500, 150,000 |
| Calendar event edits (~40 a month) recheck that event's bookmarks | ~10 bookmarks each, 4,000 | ~100 bookmarks each, 40,000 |
| Delivered notices (~10 reads each) | ~1,500, 15,000 | ~15,000, 150,000 |
| Pinned-announcement fan-out (~4 reads per member, 4 a month) | 3,200 | 32,000 |
| **Total event-driven** | **~43,000** | **~430,000** |

| | 200 users | 2,000 users |
| --- | --- | --- |
| Firestore reads | ~1.04 million/month, about 35,000/day: **$0** | ~1.43 million/month, about 48,000/day on average: **$0–$0.26** (busy days spill past the daily free tier; $0.26 if every event-driven read were billable) |
| Firestore writes | Cursor writes (about 288/day) plus ~9,000 delivery writes a month: inside the free tier | Cursor writes plus ~90,000 delivery writes a month (about 3,000/day): inside the 20,000/day free tier |
| Cloud Run | $0 at ~1–2 s/tick (~17,000 vCPU-s of the 180,000 free) | $0 |
| Cloud Scheduler | $0 | $0 |
| FCM | $0 | $0 |
| Artifact Registry | ~$0.15 | ~$0.15 |
| **Planning total** | **about $0.15 / month** | **about $0.15–$0.45 / month** |

**One-time catch-up** when the live processor first runs: the high-water scans read every existing row once, 40 rows per collection per tick. At 2,000 users that is about 50 ticks (4 hours) for registrations and 100 ticks (8 hours) for bookmarks, about 60,000 reads in total (about $0.03 if it lands on one day). The newest 5 rows per collection are read on every tick during catch-up, so new saves are not delayed behind history.

**Timeliness:** after catch-up, a new or changed registration, bookmark, event, opportunity, or preference is reconciled on the next tick (within 5 minutes). One changed document with more than 40 dependents takes one extra tick per 40. The repair sweep covers every row in about 40 ticks (3.3 hours) for 200 registrations, 80 ticks (6.7 hours) for 400 bookmarks, 33 hours for 2,000 registrations, and 67 hours for 4,000 bookmarks. That sweep is what moves a series bookmark on to its next occurrence, so a `1w` reminder for the following week's date can be late at 2,000 users; `1d` and shorter offsets are not affected.

Two ways to leave the $5 target:

- A 1-minute schedule multiplies the steady-state reads by five (about 5 million a month, about $2.10 in reads after the free tier) and shortens the repair cycle by the same factor. Redo this estimate before changing the schedule.
- Ticks that run the full 60 seconds: about 518,000 vCPU-seconds per month. After the free allotment that is roughly $8 in CPU before Firestore. Keep the batch caps, and treat a timeout in the logs as a budget incident.

Network egress between `us-central1` and `nam5` is inside the United States. At this volume it should stay small. Confirm it on the first billing report rather than treating this paragraph as an invoice.

**Operating target:** about **$5 / month**. Configure a Cloud Billing budget alert at **$23** (roughly a month of accidental 1-minute ticks or a stuck full-timeout worker) so spend is noticed before it compounds. The alert is a signal, not an automatic kill switch.

## Artifact Registry cleanup

Repository: `us-central1-docker.pkg.dev/fyi-7fa4a/notifications` (Docker). Image name: `processor`, tagged with the git commit SHA.

The setup script applies a cleanup policy that:

- **Keeps the 10 most recent versions** (`mostRecentVersions.keepCount` 10)
- **Deletes versions older than 30 days** (`olderThan` `30d`, `tagState` `ANY`)

Keep wins over delete, so the newest 10 remain even when they are older than 30 days. Untagged versions are included so abandoned CI tags do not accumulate. Ten images around 200 MB each are about 2 GB, and about 1.5 GB of that is billable (about $0.15 / month).

## IAM service accounts

Three accounts. GitHub impersonates only the deploy account, and only from `firebase-notifications.yml` on `main`.

| Account | Who uses it | Roles |
| --- | --- | --- |
| `notifications-runtime@fyi-7fa4a.iam.gserviceaccount.com` | Cloud Run runtime | `roles/datastore.user` on the project. `roles/firebasecloudmessaging.admin` on the project (the permission that matters is `cloudmessaging.messages.create`; there is no narrower predefined role). **No** `roles/run.invoker`. **No** Workload Identity binding. |
| `notifications-deploy@fyi-7fa4a.iam.gserviceaccount.com` | GitHub Actions via WIF | `roles/run.developer` on the project (**not** project-wide `roles/run.admin`). `roles/artifactregistry.writer` on the `notifications` repository only. `roles/iam.serviceAccountUser` on the **runtime** service account only, so Cloud Run can run as that identity. `roles/serviceusage.serviceUsageConsumer` on the project. Scheduler `roles/run.invoker` is bound once by the setup script (project admin), not by deploy. |
| `notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com` | Cloud Scheduler OIDC | `roles/run.invoker` on the Cloud Run service `notifications` only. Not a project-wide invoker. The Cloud Scheduler service agent has `roles/iam.serviceAccountTokenCreator` on this account only, so Scheduler can mint the OIDC token. **No** Workload Identity binding. |

Workload Identity pool `github-actions-notifications` (provider `github-notifications`) is separate from `github-actions` (Hosting) and `github-actions-firestore`. Preview Hosting credentials cannot impersonate the notifications deploy account.

Attribute condition (main branch only, this workflow only, no `pull_request`), built by `buildFirebaseNotificationsWifAttributeCondition` in `scripts/wif-attribute-condition.mjs`:

```text
assertion.repository_id=='1499321256'
&& assertion.repository_owner_id=='969214'
&& assertion.workflow_ref.startsWith('hyperfocus/1907.fyi/.github/workflows/firebase-notifications.yml@')
&& ((assertion.event_name=='push' && assertion.ref=='refs/heads/main')
    || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))
```

## Required APIs

The setup script enables:

- `run.googleapis.com`
- `cloudscheduler.googleapis.com`
- `artifactregistry.googleapis.com`
- `fcm.googleapis.com`
- `firestore.googleapis.com`
- `firebase.googleapis.com`
- `iam.googleapis.com`
- `iamcredentials.googleapis.com`
- `cloudresourcemanager.googleapis.com`
- `sts.googleapis.com`
- `firebasehosting.googleapis.com`

## GitHub variables and secrets

**No notification secrets and no service-account keys.** The VAPID private key stays in Firebase.

The setup script can set the identity variables. It does **not** set the gate variables, so a re-run cannot turn production deploys on or off.

| Variable | Set by | Purpose |
| --- | --- | --- |
| `GCP_NOTIFICATIONS_WORKLOAD_IDENTITY_PROVIDER` | setup script | Pool provider resource for `github-actions-notifications` |
| `NOTIFICATIONS_DEPLOY_SERVICE_ACCOUNT` | setup script | `notifications-deploy@fyi-7fa4a.iam.gserviceaccount.com` |
| `NOTIFICATIONS_RUNTIME_SERVICE_ACCOUNT` | setup script | Runtime service account email |
| `NOTIFICATIONS_SCHEDULER_SERVICE_ACCOUNT` | setup script | Scheduler OIDC service account email |
| `NOTIFICATIONS_PRODUCTION_DEPLOY` | **Scott** | Must be the string `true` before any Cloud Run deploy. Absent or any other value blocks deploy. |
| `NOTIFICATIONS_DEPLOY_ENABLED` | **Scott** | Must be the string `true` before a **push to `main`** may deploy. `workflow_dispatch` on `main` does not read this variable. |
| `NOTIFICATIONS_DRY_RUN` | **Scott** | `true` or unset keeps deploys in dry run. The string `false` allows real inbox writes and FCM on later ticks. |
| `NOTIFICATIONS_KILL_SWITCH` | **Scott, emergency** | The string `true` makes CI set the kill-switch environment variable. CI never sets `false`. |
| `PUBLIC_FIREBASE_VAPID_KEY` | **Scott** | Public Web Push key from the Firebase console. Repository **variable** (not a secret). Forwarded into verify / Hosting builds. Never the private key. |

`FIREBASE_PROJECT_ID` and the existing `PUBLIC_FIREBASE_*` variables stay as documented in [DEPLOYMENT.md](DEPLOYMENT.md). Region, service name, and repository are fixed in the workflow as `us-central1`, `notifications`, and `notifications`. Changing region is an edit to the workflow and this document, not a variable flip.

## CI

`.github/workflows/verify.yml` (once per pull request update, and develop pushes without an open pull request; see [DEPLOYMENT.md](DEPLOYMENT.md#workflow-execution-matrix)):

- `npm ci` and `npm test` in `services/notifications`
- `docker build` of `services/notifications` with **no push**, **no Artifact Registry auth**, and **no deploy**
- `scripts/notifications-image-isolation.mjs` against that image: invalid modes must not start, member mode has no `/v1/tick`, and processor mode has no test-push route. The containers have no credentials.

`.github/workflows/firebase-notifications.yml`:

- Triggers: `workflow_dispatch`, and `push` to `main` **only when** `services/notifications/**`, `.github/workflows/firebase-notifications.yml`, `scripts/notifications-deploy-report.mjs`, `scripts/notifications-exposure-guard.mjs`, or `scripts/notifications-image-isolation.mjs` changed. Editorial and website-only merges do not start it. **No `pull_request`.**
- Always (on those triggers): `npm ci` and `npm test` in `services/notifications`. This is the notification deploy's own gate, so it does not depend on the Hosting workflow.
- The container is built once, in the deploy job, and pushed only when the deploy conditions below hold. The separate build-only job was removed because the deploy job builds the same image.
- Push and Cloud Run deploy run only when all of the following are true:
  - the ref is `refs/heads/main`
  - the event is not `pull_request`
  - `NOTIFICATIONS_PRODUCTION_DEPLOY` is `true`
  - `GCP_NOTIFICATIONS_WORKLOAD_IDENTITY_PROVIDER`, `NOTIFICATIONS_DEPLOY_SERVICE_ACCOUNT`, `NOTIFICATIONS_RUNTIME_SERVICE_ACCOUNT`, and `NOTIFICATIONS_SCHEDULER_SERVICE_ACCOUNT` are set
  - the event is `workflow_dispatch`, **or** the event is `push` and `NOTIFICATIONS_DEPLOY_ENABLED` is `true`
  - the release is still current: no newer `main` commit changes `services/notifications`, this workflow, or its deploy-report, exposure-guard, and image-isolation scripts (`scripts/release-freshness.mjs`, path mode). The test job checks this after the tests. The deploy queue is first in, first out (`queue: max`), so a stale run never cancels a newer pending deploy. The deploy job checks again inside its lock, before authenticating, so an older run or rerun cannot replace a newer revision. A superseded run skips the deploy with a warning. If `main` cannot be resolved, the job fails and nothing deploys.
- Deploy uses `google-github-actions/auth@v3` to impersonate the deploy service account, pushes `processor:$GITHUB_SHA`, deploys the private processor and `notifications-api` from that image, sets `NOTIFICATIONS_BUILD_SHA` and `NOTIFICATIONS_HTTP_MODE`, refuses `allUsers` on the processor, and never grants a public invoker. See [Public invocation safeguards](#public-invocation-safeguards).
- The deploy job sets `deployed=true` only after Cloud Run reports a ready revision. The report job classifies the run as `completed`, `skipped`, or `failed-or-partial` from that output. A successful Hosting release, or a successful Firebase Notifications job that skipped Cloud Run, is **not** a processor deploy.
- Confirm production with authenticated `GET /health` on the Cloud Run URL. The payload is `{ ok, commit, revision, mode }`.
- Concurrency group `firebase-notifications-live` with `cancel-in-progress: false`.

**Scott must set `NOTIFICATIONS_PRODUCTION_DEPLOY` to `true` before a deploy can happen.** Until that variable is set, main pushes and manual runs only test. Build and push happen only in the deploy job. A push to `main` deploys automatically only after `NOTIFICATIONS_DEPLOY_ENABLED` is also `true`.

### Public invocation safeguards

`scripts/notifications-exposure-guard.mjs` is read-only and refuses on any missing or unexpected value. The setup script and the deploy workflow both use it.

Before `scripts/setup-notifications-wif.ps1 -AllowMemberApiPublicInvoker` changes anything, all of these must hold:

- The names are exactly `notifications` and `notifications-api`, and they resolve to different Cloud Run services.
- The processor has no public IAM member, and its invoker IAM check is not disabled.
- No rollout is in progress. Every revision the member API can serve, including tagged revisions at 0% traffic, and its next-revision template use `NOTIFICATIONS_HTTP_MODE=member` with no test authentication, extra container, or entry-point override.
- Each serving revision runs the image digest that CI pushed for its build commit, and that commit is on `origin/main`. Run `git fetch origin main` first.
- An authenticated live probe of the one serving revision reports mode `member`, returns the application's 404 for `/v1/tick`, and returns 401 for unauthenticated test-push requests. An image from before endpoint isolation fails this probe.

The script repeats the checks immediately before the grant. After it, the script reads both IAM policies again and probes again. If that fails, it removes the binding it added and stops. If the processor itself is reported public, remove that binding first. Add `-WhatIf` to run only the checks.

Each deploy applies the same rules:

1. The built image must pass `scripts/notifications-image-isolation.mjs` before it is pushed.
2. The processor must be private and in processor mode, with the scheduler identity set, before the member API is touched.
3. The first `notifications-api` deploy creates the service private. Later deploys create the new revision with no traffic and no URL. It takes traffic only after the guard accepts its mode and image.
4. The final check covers both services. It probes the live routes when the member API is public.

If a new member API revision is refused, the job fails and traffic stays pinned to the previous revision. While it is pinned, a new environment variable does not reach the serving revision. Use `notificationOps/control` for an emergency stop, or run `gcloud run services update-traffic notifications-api --to-latest` once the latest revision is known to be good. A successful deploy follows the latest revision again.

## Firestore indexes (production readiness)

`firestore.indexes.json` must stay aligned with processor queries.

Single-field collection-group indexes (`fieldOverrides`). Collection-group single-field indexes are not automatic, and an override replaces the automatic collection-scope indexes for that field, so each override lists both scopes:

- `registrations.updatedAt`: ASC and DESC, collection and collection group. Serves the high-water scan, the repair sweep (`orderBy(updatedAt).orderBy(__name__)`), and the newest-rows read during catch-up.
- `registrations.uid`: ASC, collection and collection group. Serves a member's registrations after a preference change.
- `attendance.updatedAt`: ASC and DESC, collection and collection group. Serves the attendance high-water scan and its newest-rows read.
- `notificationPreferences.updatedAt`: ASC and DESC collection, ASC collection group. Serves the preference watermark.

Composite indexes:

- Collection group `savedItems`: `type` ASC, `savedAt` ASC (implicit `__name__` ASC; high-water scan and repair sweep); `type` ASC, `savedAt` DESC (newest rows during catch-up, and the member-facing list); `type` ASC, `sourceId` ASC (bookmarks of one changed event)
- `reminderWork`: `status` + `dueAt`; `status` + `leaseExpiresAt`
- `announcements`: `pinned` + `publishAt` (implicit `__name__` ASC)
- `announcementDispatch`: `status` + `leaseExpiresAt`

Served by automatic single-field indexes, with no entry in the file: `calendarEvents.updatedAt` and `volunteerOpportunities.updatedAt` (change watermarks), `volunteerOpportunities/{id}/registrations` and `users/{uid}/savedItems` by document id, and `announcementDispatch` `status == paging` ordered by document id. A composite made of one field plus `__name__` is rejected as unnecessary, so those are not listed as composites.

Unit coverage lives in `tests/firestore-notification-indexes.test.ts`.

**Before enabling processing (resume scheduler / turn dry run off):** deploy these indexes with the Firestore deploy path, wait until every composite shows **Enabled** in the Firebase console (or `gcloud firestore indexes composite list`), and confirm a dry-run tick completes without `FAILED_PRECONDITION` / missing-index errors in Cloud Run logs. Do not resume live delivery while indexes are still building.

## Delivery guarantees and limits

Unavoidable limitations (document, do not “fix” with wider scope):

- At-least-once delivery under lease expiry: a worker that dies after FCM accept but before writing `sent` can retry; clients may see a duplicate system notification with the same tag.
- Quiet-hour deferrals and retry backoff on `reminderWork.dueAt` / `attemptCount` are preserved across reconcile refreshes of an unchanged schedule; a real schedule or offset change replaces the pending row.
- Shared-device isolation rotates and revokes the browser FCM token and deletes the prior account’s device doc when online. Offline logout records a pending detach and revokes the token when possible. Enrollment for a new account fails closed if an unresolved prior detach cannot revoke or if `getToken` would reuse that prior token — fingerprint exclusions survive cleanup that clears the pending record, and repeated enrollment attempts keep refusing the original token until a distinct replacement is confirmed. Local `deliveryAuth` is cleared immediately on the logout tab; other tabs discard their in-memory mirror and re-read IndexedDB on auth transitions and before display, so they cannot show a previous account’s delayed push and cannot wipe a newer enrollment. An orphaned Firestore device row for the previous uid may linger until that uid signs in again or an admin cleans it up.
- Announcement fan-out and per-device push use transactional claims with expiring leases so overlapping scheduler ticks cannot independently send the same channel. Successfully `sent` channels are not overwritten. Each tick uses its own lease owner (`{revision}-{pid}/{random}`), because one Cloud Run process serves several requests at once.
- A push result is recorded only while the worker still holds the claim it sent under: same lease owner and same attempt number. If the lease expired and another worker reclaimed the row, the late result is dropped and the second worker's outcome stands.
- Reconcile writes to `reminderWork` (create, refresh, cancel) and `announcementDispatch` creation are transactions. A row another worker holds a live lease on is never overwritten; once the lease expires, the next tick returns it to `pending` and reconcile can update it.
- Reminder and schedule-change delivery keys include the occurrence's start minute (`{workId}_{yyyyMMddTHHmm}Z`). A reminder already sent for one start does not block the reminder for a later, different start. Cancellation and announcement keys stay one per source.
- Immediately before sending, delivery rereads the source. A volunteer notice of any kind, including a cancellation, goes only to a member whose registration is still `confirmed`. A volunteer hours note also needs the attendance to still say `attended`. A reminder whose current start puts its offset in the future is put back to `pending` at the correct time instead of being sent early.

## Preview isolation

Hosting preview must not send real notifications and must not deploy this stack.

- `firebase-notifications.yml` has no `pull_request` trigger. Fork and same-repo pull requests never authenticate as the notifications deploy account.
- The WIF condition rejects `pull_request` and rejects every workflow except `firebase-notifications.yml`.
- The Hosting preview job keeps using `GCP_WORKLOAD_IDENTITY_PROVIDER` and `FIREBASE_DEPLOY_SERVICE_ACCOUNT` only. It does not call this workflow.
- Preview channels do not create Cloud Scheduler jobs, Artifact Registry repositories, or the Cloud Run service.
- The production service must not set `NOTIFICATIONS_AUTH_MODE=test`.
- Clients do not call `/v1/tick`. A preview website cannot enqueue `reminderWork` (rules deny it) and has no scheduler pointed at production.
- Leave `NOTIFICATIONS_PRODUCTION_DEPLOY` unset on any experiment. A manual dispatch from a branch other than `main` can test and build, and the deploy job still refuses it.

## Provisioning runbook for Scott

Do this from a machine where `gcloud` is authenticated as a project administrator and `gh` can set repository variables. Keep `NOTIFICATIONS_DRY_RUN=true` and leave `notifications-tick` paused until the dry-run tick is reviewed. Do not send a membership-wide notification.

The first setup run cannot bind invokers or create the scheduler job, because Cloud Run service `notifications` does not exist yet. The first Cloud Run deploy cannot happen until setup has created the deploy identity. Hosting cannot rewrite to a missing Cloud Run service. That order is required; it is not a circular dependency.

| Step | Approval | Command or action | Expected result |
| --- | --- | --- | --- |
| 1 | None | Confirm project `fyi-7fa4a` / `314903008502`. Do not create a project. | Blaze is active. Firestore is `nam5`. Required APIs listed below are enabled. |
| 2 | None | Confirm `PUBLIC_FIREBASE_VAPID_KEY` is the public Web Push key. Leave the private key in Firebase. | Production `messaging` already includes the public key. |
| 3 | Scott reviews | `pwsh -File scripts/setup-notifications-wif.ps1 -WhatIf` | Prints the three service accounts, pool `github-actions-notifications`, WIF condition with no `pull_request`, API list, Hosting invoker, and GitHub identity variables. Makes no cloud or GitHub change. |
| 4 | **Scott: production IAM** | `pwsh -File scripts/setup-notifications-wif.ps1` | Creates or reuses runtime, deploy, and scheduler accounts, WIF, Artifact Registry `notifications`, cleanup policy, and identity variables. Does not deploy Cloud Run, bind invokers, or create the scheduler job while the service is absent. |
| 5 | Scott | Set `NOTIFICATIONS_DRY_RUN=true`. Leave `NOTIFICATIONS_PRODUCTION_DEPLOY` and `NOTIFICATIONS_DEPLOY_ENABLED` unset. | Later deploys stay in dry run. Push-to-main deploy stays off. |
| 6 | **Scott: merge PR #68** | Merge only after CI is green. | Hosting can still deploy because live `firebase.json` has no Cloud Run rewrite yet. |
| 7 | **Scott: Cloud Run deploy** | After the split-service image is on `main`, set `NOTIFICATIONS_PRODUCTION_DEPLOY=true`. GitHub → **Firebase Notifications** → **Run workflow** on `main`. | Report job `completed`. Processor `notifications` is private. `notifications-api` is deployed from the same image and serves no `/v1/tick`. Dry run stays on. |
| 8 | **Scott: production IAM** | Re-run `pwsh -File scripts/setup-notifications-wif.ps1`. After approving public invoker on the member API only, re-run with `-AllowMemberApiPublicInvoker`. | Binds scheduler invoker on `notifications`. Refuses `allUsers` on the processor. Grants `allUsers` invoker on `notifications-api` only with that switch and only after the [public invocation safeguards](#public-invocation-safeguards) pass. A refusal before the grant changes nothing. Creates or updates paused `notifications-tick`. Does not resume a paused job. |
| 9 | Scott inspects | `$url = gcloud run services describe notifications --region us-central1 --project fyi-7fa4a --format "value(status.url)"`<br>`$token = gcloud auth print-identity-token`<br>`curl.exe -H "Authorization: Bearer $token" "$url/health"` | `{ ok, commit, revision, mode }` matches the deploy. Unauthenticated `GET $url/health` and `POST $url/v1/tick` are rejected. `notifications-api` `/v1/tick` is 404. |
| 10 | Scott inspects | Resume `notifications-tick`, run it once, then pause it again. `gcloud scheduler jobs run` refuses a `PAUSED` job. | One dry-run tick. Cloud Run `POST /v1/tick` returns 200. `notificationDryRuns/control` shows `dryRun: true`. FCM is not called. Job is paused again. |
| 11 | Scott | Apply the rewrite only after `notifications-api` exists and Hosting can invoke it. Then `node scripts/apply-notifications-hosting-rewrites.mjs`, commit `firebase.json`, and let Hosting deploy. | Both approved test-push paths rewrite to `notifications-api` in `us-central1`. `/v1/tick` is not rewritten. |
| 12 | Scott | On the production site, confirm a signed-in test-push request keeps the Firebase ID token through Hosting. Preview origins remain blocked. | Member API accepts `X-1907-Firebase-Authorization` or a forwarded Firebase token. Dry run still refuses a real push. |
| 13 | Scott | On Scott’s Android phone, open `https://1907.fyi/account/notifications/settings/`, enable push, and confirm the current device is registered. | Enrollment is ready. No test push is sent while dry run is on. |
| 14 | **Scott: live delivery** | Set `NOTIFICATIONS_DRY_RUN=false` and deploy again only after approval. | Later ticks may write inbox rows and call FCM. |
| 15 | **Scott: Android test** | Send the current-device test only to Scott’s enrolled Android device. | Inbox row and Android notification. No other member is targeted. |
| 16 | Scott | Resume `notifications-tick` only after the dry-run tick looks right and live delivery is approved if real sends should start. | Scheduler stays the only `/v1/tick` caller. |
| 17 | **Scott: automatic deploys** | Set `NOTIFICATIONS_DEPLOY_ENABLED=true` only if qualifying `main` pushes should deploy this service. | Later processor merges deploy automatically. Manual dispatch does not need this variable. |

Re-running setup or the rewrite script is safe. Setup does not resume a paused job. The rewrite script preserves unrelated Hosting rewrites and refuses conflicting notification routes.

Confirm the Cloud Billing budget alert at `$23`. Planning cost remains about `$0.15–$0.45` per month against the `$5` target.

## Controlled production acceptance (Scott’s device only)

Do not send test notifications or release queued notifications to the general membership. Keep dry run on until step 6.

1. Provision the infrastructure with delivery disabled or in dry-run mode. Leave `NOTIFICATIONS_DRY_RUN=true` and leave the scheduler paused.
2. Deploy the processor. Confirm the Firebase Notifications report is `completed` and not merely a Hosting success.
3. Resume `notifications-tick`, run it once, inspect that dry-run tick, then pause the job again. Confirm `dryRun: true` and that FCM was not called. `jobs run` does not work while the job is paused.
4. Verify production health, configuration, and deployment provenance: processor `GET /health` commit and revision, private invoker IAM, dry-run env, and no `allUsers` on `notifications`. Confirm `notifications-api` does not serve `/v1/tick`.
5. On Scott’s Android phone, open `https://1907.fyi/account/notifications/settings/`, enable push, and confirm the page says the current device is registered and eligible.
6. Obtain Scott’s approval to enable live delivery. Then set `NOTIFICATIONS_DRY_RUN` to `false` and deploy again. Keep the scheduler paused until that dry-run review is complete.
7. Send a genuine FCM test notification exclusively to Scott’s current device with **Send test notification**. Confirm the page reports that the delivery request was accepted, without claiming the phone displayed it.
8. Confirm the inbox at `/account/notifications/` contains the test row, and confirm Android shows the system notification.
9. Create one calendar draft awaiting approval. After the next scheduler tick, confirm only authorized reviewer accounts receive the review notice, and that the notice opens the matching admin page.

If any step fails, leave dry run or the kill switch available. Do not broaden the test to the membership.

A Hosting or GitHub Actions success after these steps still does not prove Cloud Run was updated. Confirm the `notifications` revision, `GET /health`, and a successful `notifications-tick` execution.

`gcloud` details live in `scripts/setup-notifications-wif.ps1`. Prefer the script to a hand-typed binding so the WIF condition stays the string from `scripts/wif-attribute-condition.mjs`.

## Rollback and emergency disable

Do these in order. The site and Hosting can stay up.

1. Write `notificationOps/control` with `killSwitch: true` (merge; leave the cursors). The next tick returns immediately and does not send. Clients cannot do this; use the Firestore console or an Admin SDK session.
2. Set Cloud Run environment variable `NOTIFICATIONS_KILL_SWITCH=true` on a new revision so a replaced control document cannot resume sending by itself. Set it on both `notifications` and `notifications-api`, and confirm the new revision is serving. Optionally set repository variable `NOTIFICATIONS_KILL_SWITCH` to `true` before the next CI deploy.
3. Pause Cloud Scheduler job `notifications-tick` in `us-central1` (`gcloud scheduler jobs pause notifications-tick --location=us-central1 --project=fyi-7fa4a`).
4. Set `NOTIFICATIONS_PRODUCTION_DEPLOY` and `NOTIFICATIONS_DEPLOY_ENABLED` to something other than `true` (or delete them) so CI cannot roll a new serving revision over the stop.
5. If the bad code is already serving, send all traffic to the previous Cloud Run revision on both `notifications` and `notifications-api`, or deploy the last known image. Remove the Hosting rewrite if test-push must stop. Do not delete the Artifact Registry repository as the first step.
6. Leave `reminderWork` and inbox history in place until the incident is understood. Deleting the queue is not required to stop sends.

To resume: clear the control-document flag, remove the kill-switch environment variable in the console (CI will not clear it), resume the scheduler, and only then restore the deploy gates. Keep dry run on for the first resumed ticks if there is any doubt.

## Local development

```bash
cd services/notifications
npm ci
npm test
npm run build
```

Emulator and test-mode notes are in `services/notifications/README.md`. Point `FIRESTORE_EMULATOR_HOST` at the emulator before any local tick. Do not point a local process at production Firestore with dry run off.
