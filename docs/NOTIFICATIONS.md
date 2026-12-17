# Notifications

Optional inbox reminders and browser push for signed-in members. The public site stays a static Hosting site. This worker is not the page server and it is not Firebase App Hosting.

Scott approved the Firebase **Blaze** plan for this stack on project `fyi-7fa4a` (number `314903008502`). Approved products: Firebase Cloud Messaging, Cloud Run, Cloud Scheduler, Firestore, Artifact Registry, and the existing GitHub Actions Workload Identity Federation pattern. Target budget is about **$5 per month**. Hosting can keep the path in [DEPLOYMENT.md](DEPLOYMENT.md).

**Confirmed as of this increment:** Blaze is active, Firestore is in `nam5`, and the required Google Cloud APIs listed below have been enabled. Service accounts, WIF, Artifact Registry, Cloud Run, and Cloud Scheduler jobs are still not provisioned until Scott runs the setup script.

Automated contributors must not run `scripts/setup-notifications-wif.ps1`, create service accounts, or deploy Cloud Run. Scott retains provisioning approval.

## Region

Firestore for this project is in `nam5` (United States multi-region). Cloud Run, Artifact Registry, and Cloud Scheduler are regional services. This stack uses **us-central1**.

`nam5` places data in the United States. **us-central1** is a Tier 1 Cloud Run region inside that footprint and is the recorded choice for the notification worker. Do not deploy the processor outside the United States.

## Architecture

```text
Cloud Scheduler (us-central1, every 5 minutes, UTC)
  -- OIDC as notifications-scheduler -->
Cloud Run service "notifications" (us-central1, request-based billing)
  -- Admin SDK as notifications-runtime -->
Firestore nam5
  reads registrations, savedItems, preferences, announcements
  writes reminderWork, inbox rows, notificationDeliveries, notificationOps
  -- when pushOptIn and not dry-run -->
Firebase Cloud Messaging --> the member's existing service worker
```

- One HTTP service: `GET /healthz`, `POST /v1/tick`. Scheduler is the only production caller.
- Production auth is a Google OIDC bearer token for a `*.gserviceaccount.com` identity. Set `NOTIFICATIONS_OIDC_AUDIENCE` to the Cloud Run service URL and `NOTIFICATIONS_OIDC_EMAIL` to `notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com`.
- The runtime uses Application Default Credentials. Do not put a service-account JSON key in the image, the repository, or GitHub.
- Each tick is capped (`MAX_DELIVERIES_PER_TICK` default 50, `MAX_RECONCILE_BATCH` default 40, `LEASE_SECONDS` default 90). A claimed row carries an expiring lease so a second worker cannot send it.
- Announcement `status` is not rewritten here. Publishing and expiry stay a read-time check. See [ARCHITECTURE.md](ARCHITECTURE.md).

### What a tick does

1. Read `notificationOps/control`. If the kill switch is on, return before lease recovery, reconcile, or delivery.
2. Return expired `reminderWork` leases to `pending`.
3. Page volunteer `registrations` (collection group) and calendar `savedItems` (collection group, `type == calendar`) with cursors stored on the control document.
4. Create or refresh `reminderWork` from those rows. Skip the write when the pending row is already current.
5. Ensure each visible pinned announcement has one `announcementDispatch/{id}` row. Each tick pages at most one announcement and at most one batch of users.
6. Claim due `pending` work and deliver an inbox row plus, when `pushOptIn` is set, an FCM notification. The FCM payload is title, body, and a same-origin `href` only.

## Data model

Browser security rules are in `firestore.rules`. The Cloud Run service uses the Admin SDK and bypasses those rules. That bypass is why the runtime service account stays least-privilege and why clients are denied on the queue.

| Path | Client rules | Purpose |
| --- | --- | --- |
| `users/{uid}/notificationPreferences/settings` | Owner read/write. No admin inheritance. No delete. | Master switch, category switches, quiet hours, `pushOptIn`. Time zone is always `America/New_York`. |
| `users/{uid}/notificationDevices/{id}` | Owner only. Document id is the first 40 hex characters of the token fingerprint. | FCM registration token, fingerprint, label, platform, timestamps. Never log the token. |
| `users/{uid}/notifications/{id}` | Owner read. Owner may set `readAt` or `dismissedAt` only. **Create is false.** | Inbox history. |
| `reminderWork/{id}` | **All client read/write denied.** | Delivery jobs. |
| `notificationDeliveries/{id}` | **All client read/write denied.** | Live per-channel attempt log (`inbox` or `push`: `sent`, `failed`, `suppressed`, `claimed`). |
| `notificationDryRuns/{id}` | **All client read/write denied.** | Simulation-only rows from dry-run ticks. Never blocks a later live send. |
| `notificationOps/control` | **All client read/write denied.** | Kill switch, dry run, batch caps, reconcile cursors (`${millis}\|${path}`). |
| `announcementDispatch/{announcementId}` | **All client read/write denied.** | Pinned-announcement fan-out cursor, dry-run cursor, and short-lived claim lease. |

`reminderWork` document id (deterministic, from `reminderWorkDocumentId`):

```text
{uid}_{type}_{sourceId}[_{occurrenceId}][_{offset}]
```

Types: `volunteer_reminder`, `event_reminder`, `important_announcement`, `volunteer_cancellation`, `event_cancellation`, `schedule_change`.

Timed offsets, at most four per category: `15m`, `30m`, `1h`, `2h`, `1d`, `2d`, `1w`. Defaults are `1d` and `1h` for volunteer commitments, and `1d` and `2h` for saved calendar events.

Statuses: `pending`, `claimed`, `done`, `cancelled`.

## How `reminderWork` is created

Clients cannot create jobs. `match /reminderWork/{workId}` is `allow read, write: if false`. Inbox creates are also `allow create: if false`.

The Cloud Run reconciler creates jobs:

- **Volunteer commitments.** Each tick reads up to `maxReconcileBatch` registration documents ordered by `updatedAt`. A confirmed registration on an `open` or `filled` opportunity with a known future start becomes one pending row per enabled offset. Cancelled registrations, demonstrations, drafts, and past starts cancel open reminder rows. A cancelled opportunity can enqueue one `volunteer_cancellation` row when that category is enabled.
- **Saved calendar events.** The same tick reads up to `maxReconcileBatch` `savedItems` with `type == calendar`, ordered by `savedAt`. Published future events become `event_reminder` rows. Cancellations and material start moves (one minute or more) follow the member's category switches.
- **Pinned announcements.** Reconcile writes `announcementDispatch/{id}` once, when the announcement is pinned, `published`, and inside its visibility window. Fan-out then reads users in document-id order. Members inside quiet hours get one `important_announcement` `reminderWork` row due at the end of quiet hours. Everyone else is delivered on that pass. The dispatch row is marked `done` when the page is short, and it is not walked again.
- **Preferences.** Missing preferences mean the defaults (master on, push off, quiet hours off, timed categories on). `masterEnabled: false` or a disabled category cancels open work for that category instead of enqueueing it.
- **Election filter.** Title, body, and source text that match the site's election-content check are suppressed. The processor does not write an inbox row and does not call FCM for that item. This is the permanent election editorial policy. It does not publish candidate, campaign, nomination, schedule, open-position, or result material.

A short page resets the cursor so the next tick starts again. Upserts do not rewrite a pending row whose due time, title hint, and href are unchanged.

## Quiet hours

Quiet hours are evaluated in `America/New_York`, including daylight-saving changes. They are off until the member turns them on. The stored default window is 21:00–07:00 (`startMinute` 1260, `endMinute` 420), which wraps past midnight because the end is earlier than the start.

A notice that comes due inside the window is not dropped. `dueAt` moves to the next time outside the window, and a later tick delivers it. Push and inbox use the same clock.

## Web push and VAPID

The site has one service worker, `public/sw.js`, at `CACHE_VERSION` **v4**. On activate (including cold starts with no open tabs) the worker fetches build-generated `/firebase-sw-config.json` and initializes Firebase Messaging. Open pages may still post `1907:FCM_CONFIG` as a redundant warm path. A `push` listener ensures background display if messaging init races the first message. Notification click handling and offline caching stay on this single worker. Do not register a second service worker. Document navigations stay network-first. Foreground messages are handled site-wide from `BaseLayout` (not only on the settings page).

The public Web Push certificate (VAPID **public** key) is the GitHub Actions repository **variable** `PUBLIC_FIREBASE_VAPID_KEY`. CI forwards it into `verify.yml` (and therefore Hosting builds) the same way as the other `PUBLIC_FIREBASE_*` values so production and preview shells can call `getToken`. It is public client configuration.

The matching **private** Web Push key stays only in Firebase (Project settings → Cloud Messaging → Web configuration). Never commit it, never store it as a GitHub secret or variable, never pass it into a workflow input, and never bake it into the browser build or the Cloud Run image.

The browser calls `getToken` with that public key and the existing service-worker registration. The token is written to `notificationDevices` for the signed-in user. An invalid FCM token deletes that device document. Tokens are not logged.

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
| Invoker | `notifications-scheduler` only. `allUsers` is never granted. |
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

The setup script creates this job **paused** when it creates it for the first time. A later run updates the target and does not resume a paused job. Scott resumes it after a dry-run review.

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

Dry run still reconciles so work is discovered. It does **not** consume live delivery state:

- Simulation rows go only to `notificationDryRuns/{id}`.
- Due `reminderWork` is claimed for the simulation, then released back to `pending` with the same `dueAt` (not marked `done`).
- Announcement fan-out records progress on `dryRunCursor` / `dryRunStatus` and leaves the live dispatch `cursor` alone.
- Live delivery treats only `sent` and `suppressed` on `notificationDeliveries` as duplicates. Dry-run rows never suppress a later real send.
- Inbox rows are not written. FCM is not called.

Dry run is not the kill switch. Use the kill switch to stop processing. Use dry run to exercise the pipeline without member-visible delivery. The emergency kill switch and default dry-run deploy stay in place.

The deploy workflow defaults dry run to **true** when `NOTIFICATIONS_DRY_RUN` is unset. Scott sets that variable to the string `false` only after a reviewed dry-run tick.

Local and emulator runs use `NOTIFICATIONS_AUTH_MODE=test` or `EMULATOR` and header `X-Notification-Test-Secret`. Production must leave `NOTIFICATIONS_AUTH_MODE` unset. A missing test secret fails closed. Do not set test mode on the production service.

## Cost estimate

Planning estimate for a 30-day month. Recheck the Cloud Billing report after the first real month. Prices used are public list prices for Blaze / Tier 1 request-based Cloud Run and Firestore standard edition in a United States multi-region:

- Firestore reads $0.06 / 100,000; writes $0.18 / 100,000
- Blaze daily free tier still applies: 50,000 reads, 20,000 writes, 20,000 deletes, 1 GiB stored
- Cloud Run request-based: $0.000024 / vCPU-second, $0.0000025 / GiB-second, $0.40 / million requests, with a monthly free allotment of 180,000 vCPU-seconds, 360,000 GiB-seconds, and 2 million requests
- Cloud Scheduler: $0.10 per job per month, first 3 jobs included
- FCM HTTP v1 standard messages: no per-message fee
- Artifact Registry: $0.10 / GB-month after 0.5 GB

Assumptions that keep the estimate near $5:

- Scheduler every 5 minutes (8,640 ticks)
- Both collection groups stay at or above one page (40 documents), so each tick reads 40 registrations and 40 saved calendar items
- About 12 document reads per reconciled row (the row, preferences, the source record, and existing `reminderWork` lookups). Unchanged pending rows are not rewritten
- A few extra reads per tick for the control document, due-work query, lease query, and pinned announcements
- Average tick about 5 seconds at 1 vCPU and 512Mi, then the instance scales to zero
- Delivery writes: a few hundred to a few thousand per month (inbox, delivery log, job status). A pinned announcement adds about two reads per user once, not every tick

At that rate the worker reads on the order of **8.4 million documents per month**. After the daily free reads (about 1.5 million per month) the billable remainder is about **6.9 million reads, about $4.13**. Cursor writes and delivery writes stay inside the daily free write tier at these volumes. Cloud Run, Scheduler, and FCM stay at **$0** inside the free allotments. Ten kept container images are about **$0.15**.

| | 200 users | 2,000 users |
| --- | --- | --- |
| Firestore reads | ~$4.13 after the free tier | ~$4.13 for reconcile. Fan-out adds a few thousand reads per pinned announcement |
| Firestore writes | Inside the free tier | Inside the free tier at a few thousand deliveries per month |
| Cloud Run | $0 at ~5 s/tick | $0 (tick rate does not grow with headcount) |
| Cloud Scheduler | $0 | $0 |
| FCM | $0 | $0 |
| Artifact Registry | ~$0.15 | ~$0.15 |
| **Planning total** | **about $4.30 / month** | **about $4.30–$4.60 / month** |

Once each collection group has at least 40 rows, reconcile **read cost follows the tick rate, not the headcount**. Two thousand users do not cost ten times two hundred users. They are visited less often because the cursor moves 40 rows per tick.

Two ways to leave the $5 target:

- A 1-minute schedule multiplies reconcile reads by about five (on the order of $20 in reads).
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
| `notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com` | Cloud Scheduler OIDC | `roles/run.invoker` on the Cloud Run service `notifications` only. Not a project-wide invoker. **No** Workload Identity binding. |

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

`.github/workflows/verify.yml` (pull requests and `main` via CI / Hosting):

- `npm ci` and `npm test` in `services/notifications`
- `docker build` of `services/notifications` with **no push**, **no Artifact Registry auth**, and **no deploy**

`.github/workflows/firebase-notifications.yml`:

- Triggers: `workflow_dispatch`, and `push` to `main`. **No `pull_request`.**
- Always (those triggers): `npm ci` and `npm test` in `services/notifications`, then `docker build` with **no push**.
- Push and Cloud Run deploy run only when all of the following are true:
  - the ref is `refs/heads/main`
  - the event is not `pull_request`
  - `NOTIFICATIONS_PRODUCTION_DEPLOY` is `true`
  - `GCP_NOTIFICATIONS_WORKLOAD_IDENTITY_PROVIDER`, `NOTIFICATIONS_DEPLOY_SERVICE_ACCOUNT`, `NOTIFICATIONS_RUNTIME_SERVICE_ACCOUNT`, and `NOTIFICATIONS_SCHEDULER_SERVICE_ACCOUNT` are set
  - the event is `workflow_dispatch`, **or** the event is `push` and `NOTIFICATIONS_DEPLOY_ENABLED` is `true`
- Deploy uses `google-github-actions/auth@v3` to impersonate the deploy service account, pushes `processor:$GITHUB_SHA`, and deploys the limits in `cloudrun.yaml`.
- Concurrency group `firebase-notifications-live` with `cancel-in-progress: false`.

**Scott must set `NOTIFICATIONS_PRODUCTION_DEPLOY` to `true` before a deploy can happen.** Until that variable is set, main pushes and manual runs only build and test.

## Firestore indexes (production readiness)

`firestore.indexes.json` must stay aligned with processor queries:

- Collection group `registrations`: `updatedAt` ASC, `__name__` ASC
- Collection group `savedItems`: `type` ASC, `savedAt` ASC, `__name__` ASC (plus the existing member-facing `savedAt` DESC index)
- `reminderWork`: `status` + `dueAt`; `status` + `leaseExpiresAt`
- `announcements`: `pinned` + `publishAt` + `__name__`
- `announcementDispatch`: `status` + `__name__`; `status` + `leaseExpiresAt`

Unit coverage lives in `tests/firestore-notification-indexes.test.ts`.

**Before enabling processing (resume scheduler / turn dry run off):** deploy these indexes with the Firestore deploy path, wait until every composite shows **Enabled** in the Firebase console (or `gcloud firestore indexes composite list`), and confirm a dry-run tick completes without `FAILED_PRECONDITION` / missing-index errors in Cloud Run logs. Do not resume live delivery while indexes are still building.

## Delivery guarantees and limits

Unavoidable limitations (document, do not “fix” with wider scope):

- At-least-once delivery under lease expiry: a worker that dies after FCM accept but before writing `sent` can retry; clients may see a duplicate system notification with the same tag.
- Quiet-hour deferrals and retry backoff on `reminderWork.dueAt` / `attemptCount` are preserved across reconcile refreshes of an unchanged schedule; a real schedule or offset change replaces the pending row.
- Shared-device isolation rotates and revokes the browser FCM token and deletes the prior account’s device doc when online. Offline logout records a pending detach and revokes the token when possible; a previous account cannot keep receiving after revoke, but the old Firestore device row may linger until that uid signs in again or an admin cleans it up.
- Announcement fan-out and per-device push use transactional claims with expiring leases so overlapping scheduler ticks cannot independently send the same channel. Successfully `sent` channels are not overwritten.

## Preview isolation

Hosting preview must not send real notifications and must not deploy this stack.

- `firebase-notifications.yml` has no `pull_request` trigger. Fork and same-repo pull requests never authenticate as the notifications deploy account.
- The WIF condition rejects `pull_request` and rejects every workflow except `firebase-notifications.yml`.
- The Hosting preview job keeps using `GCP_WORKLOAD_IDENTITY_PROVIDER` and `FIREBASE_DEPLOY_SERVICE_ACCOUNT` only. It does not call this workflow.
- Preview channels do not create Cloud Scheduler jobs, Artifact Registry repositories, or the Cloud Run service.
- The production service must not set `NOTIFICATIONS_AUTH_MODE=test`.
- Clients do not call `/v1/tick`. A preview website cannot enqueue `reminderWork` (rules deny it) and has no scheduler pointed at production.
- Leave `NOTIFICATIONS_PRODUCTION_DEPLOY` unset on any experiment. A manual dispatch from a branch other than `main` can test and build, and the deploy job still refuses it.

## Provisioning steps for Scott

Do this from a machine where `gcloud` is authenticated as a project administrator and `gh` can set repository variables. Read the `-WhatIf` output before applying.

1. Confirm Firebase / Google Cloud project `fyi-7fa4a`, number `314903008502`. Blaze is already active, Firestore is already in `nam5`, and the required APIs are already enabled. Do not create a new project.
2. In Firebase console → Project settings → Cloud Messaging → Web configuration, generate a Web Push certificate if one does not exist. Copy only the **public** key. Leave the private key in Firebase.
3. Dry run (default region `us-central1`):

```powershell
pwsh -File scripts/setup-notifications-wif.ps1 -WhatIf
```

Confirm project `fyi-7fa4a`, number `314903008502`, region `us-central1`, the three service accounts, pool `github-actions-notifications`, the attribute condition (no `pull_request`), the API list, and the GitHub variable list.

4. Apply after that review (still Scott-only; automated contributors do not run this):

```powershell
pwsh -File scripts/setup-notifications-wif.ps1
```

The script is idempotent. It creates or reuses the three service accounts and the least-privilege bindings, creates or updates pool `github-actions-notifications` and provider `github-notifications`, creates the Artifact Registry repository in `us-central1` and the keep-10 cleanup policy, binds `roles/run.invoker` for the scheduler account when the Cloud Run service already exists, and creates the scheduler job **paused** when the service URL already exists. It does not deploy a container. It does not resume a paused job. It does not set the gate variables. APIs are already enabled; the script may still call enable as a no-op.

5. Set GitHub repository **variables** (the script prints the identity values; set the gates yourself):
   - Identity variables, if you used `-SkipGitHubVariables`
   - `PUBLIC_FIREBASE_VAPID_KEY` = the public Web Push key only (never the private key)
   - `NOTIFICATIONS_DRY_RUN` = `true`
   - Leave `NOTIFICATIONS_PRODUCTION_DEPLOY` unset or any value other than `true`
   - Leave `NOTIFICATIONS_DEPLOY_ENABLED` unset
6. Open a pull request and confirm the Hosting preview comment does not mention a notification deploy, and that `Firebase Notifications` did not run.
7. When it is time to deploy a dry-run revision, set `NOTIFICATIONS_PRODUCTION_DEPLOY` to `true` and run **Firebase Notifications** → **Run workflow** on `main`. Confirm the revision has min instances 0, max 2, 1 CPU, 512Mi, timeout 60s, and `NOTIFICATIONS_DRY_RUN=true`.
8. If the script could not create the scheduler job because the service did not exist yet, run the script once more (or the `gcloud scheduler` command it prints). The new job stays paused.
9. Resume `notifications-tick` only after a dry-run tick in the Cloud Run logs shows `dryRun: true` and no FCM send.
10. Set `NOTIFICATIONS_DRY_RUN` to `false` and deploy again only when that dry run looks right. Real inbox rows and pushes start on later ticks.
11. Set `NOTIFICATIONS_DEPLOY_ENABLED` to `true` only if pushes to `main` should deploy this service. Manual `workflow_dispatch` does not need that variable.

`gcloud` details live in `scripts/setup-notifications-wif.ps1`. Prefer the script to a hand-typed binding so the WIF condition stays the string from `scripts/wif-attribute-condition.mjs`.

## Rollback and emergency disable

Do these in order. The site and Hosting can stay up.

1. Write `notificationOps/control` with `killSwitch: true` (merge; leave the cursors). The next tick returns immediately and does not send. Clients cannot do this; use the Firestore console or an Admin SDK session.
2. Set Cloud Run environment variable `NOTIFICATIONS_KILL_SWITCH=true` on a new revision so a replaced control document cannot resume sending by itself. Optionally set repository variable `NOTIFICATIONS_KILL_SWITCH` to `true` before the next CI deploy.
3. Pause Cloud Scheduler job `notifications-tick` in `us-central1` (`gcloud scheduler jobs pause notifications-tick --location=us-central1 --project=fyi-7fa4a`).
4. Set `NOTIFICATIONS_PRODUCTION_DEPLOY` and `NOTIFICATIONS_DEPLOY_ENABLED` to something other than `true` (or delete them) so CI cannot roll a new serving revision over the stop.
5. If the bad code is already serving, send all traffic to the previous Cloud Run revision, or deploy the last known image. Do not delete the Artifact Registry repository as the first step.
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
