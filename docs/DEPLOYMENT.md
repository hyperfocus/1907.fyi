# Deployment

1907.fyi is a static site. Production hosting is classic Firebase Hosting, not Firebase App Hosting. There is no `apphosting.yaml`. Pages are not served by Cloud Run.

Scott approved the Firebase **Blaze** plan for notification delivery on project `fyi-7fa4a`. Blaze is active, Firestore is in `nam5`, and the required notification APIs are enabled. That approval covers Firebase Cloud Messaging, Cloud Run, Cloud Scheduler, Firestore, Artifact Registry, and the existing GitHub Actions Workload Identity Federation. Cloud Run, Scheduler, and Artifact Registry use **us-central1**. Hosting may still use the classic Hosting path in this document. Notification architecture, cost, IAM, and provisioning steps are in [NOTIFICATIONS.md](NOTIFICATIONS.md). Production identities and the dry-run processor are provisioned. Live delivery, the Hosting test-push rewrite, and automatic `main` deploys remain gated. Scott retains approval for live sends and any further IAM change. Automated contributors must not run `scripts/setup-notifications-wif.ps1` or deploy the notification service unless Scott explicitly asks.

Public Web Push uses repository variable `PUBLIC_FIREBASE_VAPID_KEY` (public key only). CI forwards it into verify and Hosting builds. Never store or export the private VAPID key.

The production domain is `https://1907.fyi`. The Firebase project ID and Hosting site ID are both `fyi-7fa4a` (project number `314903008502`). Those identifiers are recorded in `.firebaserc` and `firebase.json`. This repository does not create cloud resources, change DNS, or run `firebase deploy` from an automated contributor session.

## What is already configured

`firebase.json` points Hosting at Astro’s `dist/` directory and names the Hosting site `fyi-7fa4a`.

- `trailingSlash` and `cleanUrls` match Astro, so `/calendar/` is the built `calendar/index.html`.
- There is no rewrite to `index.html`. A rewrite would hide Astro’s real routes.
- `dist/404.html` is Astro’s not-found page. Firebase Hosting serves that file for unknown paths.
- The default cache header is `no-cache`, which covers HTML, the sitemap, and other pages that change when content changes.
- `/sw.js`, `/pagefind/**`, and `**/*.ics` stay `no-cache` so a new service worker, search index, or calendar file is not stuck behind a long cache.
- `/account/**` and `/admin/**` use `Cache-Control: no-store`.
- `/_astro/**` is cached for a year and marked immutable. Those files are fingerprinted.
- Content-Security-Policy allows Pagefind’s WebAssembly with `'wasm-unsafe-eval'` only. It does not allow unrestricted `'unsafe-eval'`. It also allows the Google / Firebase origins required for Google sign-in and Firestore.
- `firestore.rules` and `firestore.indexes.json` are version-controlled. Emulator ports for Auth and Firestore are declared under `emulators` in `firebase.json`.
- `**/gha-creds-*.json` is ignored so a Workload Identity Federation credential file written into the workspace is never uploaded with the site.

`.firebaserc` sets the default project to `fyi-7fa4a`. Do not commit a service-account key, a token, or a `.env` file. Copy `.env.example` locally when testing Auth against emulators or a configured web app.

### CI (shared verify)

`.github/workflows/verify.yml` is the single reusable verification definition. Its jobs:

- `static`: typecheck, lint, unit tests, notification processor tests, notification container build with no push, configured and unconfigured production builds (plus a deploy-artifact assertion that rejects emulator hooks), and `npm run test:links` (including service-worker precache checks and Hosting-equivalent header checks for search and `sw.js`). It then packs the deploy build with its provenance manifest (`scripts/release-provenance.mjs record`) and uploads both as the `site-release-attempt-<run attempt>` artifact (see [Run attempts and reruns](#run-attempts-and-reruns)).
- `rules`: Firebase Emulator Suite rules tests, when the plan requires them.
- `mcp-e2e`: MCP calendar end-to-end tests against the emulators, in parallel with the rules tests, when the rules suite is required.
- `browser`: Playwright browser tests against Auth/Firestore emulators. This is the longest job.
- `verify` (aggregate): fails unless `static` succeeded and every required suite succeeded, including the MCP end-to-end job when rules are required. A skipped suite is not a pass. It keeps the check name `verify / verify`, which callers report and promotion requires.

The static job always runs, including both production builds, the deploy build, link checks and the provenance record, so every verification still produces a promotable artifact. `scripts/validation-plan.mjs` decides whether the notification, MCP, rules and browser suites are required for the changed files. Full regression is required for security-sensitive, authentication, authorization, shared-dependency and CI/CD changes, for any unclassified path, when the file list cannot be read, and when `force_full` is set. A skipped suite is written to the job summary as skipped. It is never reported as passed. See [Change-based validation](#change-based-validation). Callers pass the `PUBLIC_FIREBASE_*` and `PUBLIC_ORGANIZATION_OPERATIONS` repository **variables** as `workflow_call` inputs. Browser tests always force project `demo-1907-fyi` via `scripts/emulator-browser-env.mjs` and ignore production variables so emulator config cannot leak into the Hosting artifact.

`.github/workflows/ci.yml` calls that reusable workflow for pushes to `develop` and for pull requests into branches other than `main` (`pull_request: branches-ignore: [main]`). It also listens for `edited`, so retargeting a pull request onto a branch other than `main` verifies again. A title or description edit starts a run that does not verify and does not cancel the pull request's running verification. Its `route` job (`scripts/branch-verification.mjs`) skips a `develop` push when an open pull request from `develop` exists, because that push also triggers the pull request's verification. If the open pull requests cannot be listed, or the route job fails, the push is verified. It does not deploy.

### Hosting deploy workflow

`.github/workflows/firebase-hosting.yml` runs the authoritative verification for pull requests into `main` and deploys the preview from that run's artifact. After the merge, it promotes that same artifact to production. It does not rebuild or rerun the suite.

| Stage | What runs |
| --- | --- |
| Development | Targeted tests locally while building (see [CONTRIBUTING.md](../CONTRIBUTING.md)) |
| Pull request into `main` from `hyperfocus/1907.fyi`: opened, new commits, reopened, or retargeted to `main` | Full verification, once per update → **Hosting verification** check → temporary Hosting preview channel `pr-<number>` → PR comment (Hosting only; never Firestore) |
| Pull request into `main`: title or description edited | **Hosting verification** re-checks the head's existing verification; no suite runs and nothing is cancelled. Label changes start nothing. |
| Push to `develop` with an open pull request | `ci.yml` route job only; no duplicate verification |
| Push to `main` (the merge) | `release-gate` → `promote` (provenance checks) → production Firestore (`deploy-firestore.yml`) → live Hosting of the promoted artifact |
| Manual `workflow_dispatch` on `main`, `promote-verified-artifact` (default) | Same as a push: retries promotion of the merged pull request's verified artifact |
| Manual `workflow_dispatch` on `main`, `rebuild-and-verify` with confirmation `rebuild main` | Explicitly authorized recovery only: full verification of `main`, then promotion of that run's own build |

Production Firestore deploys on every current, promoted `main` release, whichever files changed. `release-gate` skips the whole release when the commit is no longer the `main` tip. See [Release freshness and ordering](#release-freshness-and-ordering).

### Verified artifact promotion

Pull request verification checks out GitHub's merge candidate (`refs/pull/<n>/merge`): the pull request head merged onto the current `main`. The `static` job builds the deploy artifact from that checkout and writes `provenance.json` next to `site-dist.tar.gz`. The manifest records:

- Repository, workflow reference (`firebase-hosting.yml`), event, run id and attempt.
- The tested commit, its source tree, and its parents (the base and the pull request head).
- Pull request number, head SHA, head branch and repository, base SHA and base branch.
- The public `PUBLIC_FIREBASE_*` and `PUBLIC_ORGANIZATION_OPERATIONS` build configuration and its SHA-256 fingerprint.
- The archive's SHA-256, size and file count.

The final merge commit has a different SHA from the tested merge candidate, and squash or rebase merges differ again. So promotion compares source trees, not commit SHAs: the merged `main` commit must have exactly the tree that was tested. Matching the pull request head alone is not enough, because `main` may have moved after verification.

`promote` (`scripts/release-provenance.mjs promote --source pull-request`) fails closed unless every check passes:

1. Exactly one pull request into `main` was merged as this commit. A direct push to `main` has no verified artifact.
2. The pull request's head and base are this repository. Fork artifacts are never promoted.
3. It uses the newest `firebase-hosting.yml` `pull_request` run for the final head SHA. It never falls back to an older run. That run is completed with conclusion `success`, and its `verify / verify` job succeeded. The only runs it passes over are title or description edits, identified positively: the run's `classify` job is named `Pull request metadata edit` and succeeded, and no verification job ran. A run that cannot be identified that way, including one whose jobs cannot be listed, is treated as the verification run and refused if it verified nothing.
4. The bundle comes from the latest attempt of that run's static job, which must have succeeded. The `verify / verify` aggregate must have succeeded at that attempt or later. The run must have exactly one unexpired `site-release-attempt-<that attempt>` artifact, and the manifest must record the same attempt. If the job or artifact listing is incomplete, promotion refuses. The downloaded zip stays in memory, and its SHA-256 must equal GitHub's recorded digest before any entry is read. The storage download never receives the token.
5. The manifest was written by that run, for that pull request and final head, against `main`. The tested commit's second parent is the final head.
6. The tested tree equals the tree of the merged `main` commit.
7. The archive's SHA-256 matches the manifest.
8. The recorded build configuration equals the current repository variables, and `assert-firebase-build.mjs --mode deploy` passes on the unpacked build.

Archives are parsed in memory by `scripts/release-archive.mjs`. No external `tar` or `unzip` runs, and nothing is written until every entry has been checked:

- The artifact zip must contain exactly `provenance.json` and `site-dist.tar.gz`, as regular files. Each must be stored or deflated, unencrypted, and pass its size and CRC checks. Anything else is refused, including a third file, a duplicate, a path, a symbolic link, zip64 and multi-disk archives.
- The site archive's SHA-256 is compared with the manifest (and, in production, with promotion's output) before it is parsed. It is then accepted only as regular files and directories with plain relative paths. Absolute paths, drive letters, backslashes, `.` and `..` segments, symbolic and hard links, devices, duplicate or case-colliding names, a file used as a directory, bad header checksums and truncation are all refused. Files are written into a fresh `dist/` and must stay inside it.
- A bundle directory must contain exactly those two files. The file count must match the manifest.
- `record` writes the archive itself, with sorted paths and fixed modes, owners and timestamps, so the same build always produces the same digest.

Promotion is read-only (`contents`, `actions` and `pull-requests` read; no `id-token`). It runs before Firestore, so a refused artifact blocks the whole release. It hands the bundle to `production` as a run artifact, and its SHA-256 as a job output. Production unpacks only an archive with that SHA-256. A missing, expired, corrupted, tampered, mismatched, failed or untrusted artifact is refused and nothing deploys. Promotion never substitutes another artifact and never rebuilds.

Pull request artifacts are kept for 30 days (about 2.3 MB each). Recovery rebuild artifacts and develop-push artifacts are kept for 1 day.

### Hosting verification (the merge check)

Pull request events into `main` start `firebase-hosting.yml` for these `pull_request` types: `opened`, `synchronize`, `reopened` and `edited`. GitHub's default types omit `edited`, and changing a pull request's base branch is an `edited` event. Before this was added, retargeting a pull request to `main` started no Hosting run. That is how [PR #49](https://github.com/hyperfocus/1907.fyi/pull/49) was merged with only standalone CI (`ci.yml`, which had run while its base was another branch), and why its promotion found no verified artifact. `ci.yml` and the Hosting workflow both call `verify.yml`, so their `verify / …` check names are identical, and a `verify / verify` from CI on the same head looked like a pass.

| Pull request event into `main` | `classify` | `verify` (full suites) | Preview | **Hosting verification** |
| --- | --- | --- | --- | --- |
| Opened, new commits (`synchronize`), reopened | `Pull request update` | runs | runs (same repository) | checks this run's verification |
| Retargeted to `main` (`edited` with `changes.base`) | `Pull request update` | runs | runs (same repository) | checks this run's verification |
| Title or description edited (`edited` without `changes.base`) | `Pull request metadata edit` | skipped | skipped | re-checks the newest verification of the same head, waiting for it if it is still running. The suites are not run again. GitHub starts this run because a retarget is the same `edited` event, and required checks read the latest run of this workflow, so the merge check has to be reported again. |
| Labels added or removed | no run | — | — | — |

The **Hosting verification** job (`scripts/release-provenance.mjs gate`) is the merge check. It runs for every pull request event into `main` with `always()`, so it is never skipped: GitHub counts a skipped required check as passing. It reports failure when the run's verification failed or was cancelled. Otherwise it passes only when all of the following hold:

- The pull request is open, targets `main`, and its head is this repository (forks never pass).
- The live pull request head equals the head this run was started for. A newer head's run reports for that head.
- The verification run is a `firebase-hosting.yml` `pull_request` run for that head, from this repository, whose static job and `verify / verify` succeeded. For a title or description edit, it is the head's newest non-edit run, which must have completed successfully.
- The run has exactly one unexpired `site-release-attempt-<n>` artifact for the verified attempt, and its downloaded zip matches GitHub's digest.
- The manifest names this pull request, head and `main`; the tested commit's second parent is the head; the archive matches the manifest's digest; and the build configuration equals the current repository variables.
- The tested tree equals the tree of GitHub's current merge candidate (`merge_commit_sha`). If `main` moved after verification, or the branch conflicts with `main`, the check fails until the branch is updated.

These are promotion's checks, applied before the merge instead of after it. Standalone CI cannot satisfy the check: only the Hosting workflow has a job named `Hosting verification`. Title and description edits never cancel a running verification, because they use their own concurrency groups, and a newer edit replaces only an older edit's re-check. A title or description edit's re-check waits for a running verification (up to 50 minutes), so it never reports ahead of that run's own check.

#### Missing or failed Hosting verification

| Cause | Recovery |
| --- | --- |
| The pull request was retargeted to `main` before this fix, or no Hosting run exists for the head | Push a commit to the branch, or close and reopen the pull request. Either starts full verification of the current head. |
| `main` moved after verification ("differs from main") or the branch conflicts with `main` | **Update branch** (merge `main` into the head), or merge `main` into `develop` and push. The new head is verified. |
| The verification failed or was cancelled | Fix the failure and push, or **Re-run all jobs** on the latest run for the head. |
| A title or description edit's re-check timed out while verification was still running | Re-run that run's **Hosting verification** job after the verification finishes. |
| The artifact expired (more than 30 days) or the build configuration changed | Push a commit, or close and reopen the pull request, to verify again with the current settings. |

Never merge with a failing or missing **Hosting verification**. The merge would be refused at promotion and production would stay on the previous release.

### Recovering a missing or rejected artifact

If `promote` refuses a release, production stays on the previous release. Read the refusal in the run summary, then:

| Cause | Recovery |
| --- | --- |
| Transient GitHub API or deploy failure | **Re-run failed jobs** or **Re-run all jobs** of that run while it is still the `main` tip, or dispatch **Firebase Hosting** on `main` with `promote-verified-artifact`. Each picks up exactly the bundle its own checks verified (see [Run attempts and reruns](#run-attempts-and-reruns)). If a newer commit is on `main`, the rerun is skipped as superseded. |
| `main` moved after the pull request was verified (another merge landed first), or the final head was never verified (for example, [PR #49](https://github.com/hyperfocus/1907.fyi/pull/49), retargeted to `main` before **Hosting verification** existed) | Preferred: open a follow-up pull request from an updated `develop` (`main` merged in). Its verification is authoritative, and its merge promotes normally. |
| Artifact expired (more than 30 days between verification and merge), a direct push to `main`, a fork pull request, a build-configuration change after verification, or no other path | With Scott's explicit approval only: dispatch **Firebase Hosting** on `main` with `rebuild-and-verify` and confirmation text `rebuild main`. The run fully verifies `main` (every gate), then promotes that run's own build (`--source same-run`) through the same freshness, Firestore-before-Hosting and production locks. A wrong or missing confirmation runs nothing. |

Never deploy from a laptop to work around a refusal, and never edit or re-upload an artifact.

### Run attempts and reruns

A rerun keeps, on the same workflow run, the artifacts that earlier attempts uploaded from jobs it does not re-run. (Observed on this repository: a job that is re-run loses the artifact it uploaded in the earlier attempt.) Nothing depends on either behavior. Every bundle is named after the attempt that uploaded it, and every consumer asks for exactly one name:

- `verify.yml`'s static job uploads `site-release-attempt-<n>` and reports that name as the `artifact_name` output.
- The preview downloads exactly `needs.verify.outputs.artifact_name`.
- Promotion reads the latest execution of each job (`jobs?filter=latest`). It takes the static job's attempt. It requires that the static job succeeded and that `verify / verify` succeeded at that attempt or later, and it requires exactly one artifact with that attempt's name and a manifest recording the same attempt. Anything else is refused: no artifact for that attempt, two with the same name, a manifest from another attempt, an incomplete listing, a legacy name without an attempt, or a run whose latest attempt failed.
- Promotion uploads `verified-release-attempt-<n>` and reports the name as `release_artifact`. Production downloads exactly that name and unpacks only an archive with promotion's SHA-256.
- Downloads go through the run's artifact API (`run-id` and `github-token`, with `actions: read`), which also lists the artifacts that earlier attempts' jobs uploaded and that were not re-run. A partial rerun that reuses an earlier job's outputs therefore still finds the bundle those outputs name.

| Rerun | What is used |
| --- | --- |
| **Re-run all jobs** of a pull request run | The new attempt's static build. The earlier attempt's bundle is ignored. |
| **Re-run failed jobs** of a pull request run (for example, only the browser suite) | The static job did not run again, so its earlier bundle stays the verified one. The new aggregate covers it. |
| **Re-run failed jobs** or **Re-run all jobs** on `main` | Promotion selects as above. Production uses the bundle of the promotion whose outputs it received. The in-lock freshness check still applies. |
| `promote-verified-artifact` dispatch | A new run. It selects the merged pull request's verified attempt as above. |
| `rebuild-and-verify` dispatch, or a rerun of it | `--source same-run` selects this run's latest static attempt the same way. |

### Change-based validation

Measured on recent pull request runs, wall-clock verification is about 19 minutes, almost all of it the browser job (about 18 minutes). The static job is about 2 minutes. Rules tests and MCP end-to-end tests now run in parallel, and both finish while the browser job is running. The browser suite stays on one worker because those tests share one emulator and one preview server. Skipping a suite saves runner time on every selected run, and saves wall-clock time when the browser suite is not required.

| Change | Suites |
| --- | --- |
| Documentation only | static |
| Editorial content, frontend, install experience | static and browser |
| Calendar | static, browser, rules and MCP |
| Volunteer | static, browser and rules |
| Notifications | static, notification tests, rules and browser |
| MCP service | static, MCP tests and rules |
| Rules, auth, admin, account, lockfiles, workflows, release scripts, or any unclassified path | full regression |

Request a full run from **Actions → Full validation → Run workflow**. The same workflow runs every Monday. Rebuild recovery (`rebuild-and-verify`) also forces a full run. The job summary lists each suite as run or skipped and why.

A selected run still builds and records the deploy artifact. Promotion, freshness checks and the Hosting verification check are unchanged: they require `verify / verify` and the static artifact, not a second full suite after the merge. Duplicate verification of a `develop` push that an open pull request already covers remains skipped by `ci.yml`.

Authentication uses [google-github-actions/auth@v3](https://github.com/google-github-actions/auth) with Workload Identity Federation and service-account impersonation (`create_credentials_file` / ADC). The credentials-file path does **not** use a `token_lifetime` input (that input is not supported on auth@v3; access-token lifetime only applies when `token_format: access_token`). Deploys use **firebase-tools@14.12.0**. Channel deploy flags validated for that version: `hosting:channel:deploy <id> --expires --project --non-interactive --json` (site comes from `firebase.json`; there is no `--site` flag on channel deploy). Live Hosting: `firebase deploy --only hosting --project --non-interactive`. Production Firestore (before Hosting): reusable `.github/workflows/deploy-firestore.yml` runs `firebase deploy --only firestore`.

Security controls:

- Workflow default permissions are empty; each job grants only what it needs.
- Deploy jobs request `id-token: write` only when they authenticate.
- Preview deploy runs only when `github.event.pull_request.head.repo.full_name == github.repository`, so fork pull requests never reach auth or deploy.
- Preview Hosting uses `GCP_WORKLOAD_IDENTITY_PROVIDER` + `FIREBASE_DEPLOY_SERVICE_ACCOUNT` (Hosting SA only).
- Production Firestore uses `GCP_FIRESTORE_WORKLOAD_IDENTITY_PROVIDER` + `FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT` (Firestore SA only). Hosting production waits on that job.
- Preview channels never modify production Firestore rules or indexes.
- A Hosting site holds at most 50 preview channels. Before each preview deploy, the preview job deletes the `pr-<number>` channels of closed pull requests (never `live`, other channels or open pull requests' previews). A deploy that still hits the quota fails with the Firebase error in the log and an annotation.
- Client calendar and volunteer mutations are blocked on Hosting preview hostnames; write testing uses Auth/Firestore emulators (`demo-1907-fyi`).
- Production Hosting uses concurrency group `firebase-hosting-live`; production Firestore uses `firebase-firestore-live`. Both set `cancel-in-progress: false` and `queue: max`.

The workflow does not merge pull requests.

### Release freshness and ordering

Concurrency groups run one production deploy at a time, but they do not order deploys by commit. Without another check, an older run could deploy over a newer release. That older run could be a merge whose verification finished late, a rerun of an earlier workflow run, or one of two overlapping merges. `scripts/release-freshness.mjs` prevents this.

- **First-in, first-out deploy queues.** Production Firestore, Hosting and notification deploys use `concurrency` with `queue: max` and `cancel-in-progress: false`. By default, GitHub keeps one pending job per group, and a newly queued job cancels it. An older, slow promotion, a rerun, or a manual Firestore dispatch could then cancel a newer release's pending deploy, find itself stale, and skip, so nothing would deploy. With `queue: max`, up to 100 jobs wait in the order they started waiting, and none is cancelled to make room. Queue order is not commit order, so the in-lock check below still decides what deploys.
- **Before any work.** `release-gate` runs first on `main` (after verification only in a rebuild recovery). Promotion runs only if it reports `fresh=true`.
- **Previews.** A pull request preview checks that the run verified the pull request's current head before deploying, so a rerun of an older run cannot replace a newer preview. Preview groups keep `cancel-in-progress: true`, which cannot be combined with `queue: max`.
- **Inside each deploy lock, before authenticating.** The production Hosting job, `deploy-firestore.yml` (automatic and manual Firestore), the notification deploy job, and the MCP deploy job check again after they hold their concurrency lock. If the commit is stale, the job skips authentication and every mutation step, ends successfully, and adds a `Superseded release` warning to the run summary. Job success is not evidence that production changed.
- **Exact mode** (Hosting and Firestore): the commit must equal the current `main` tip from `git ls-remote`. Every push to `main` starts its own Hosting and Firestore release, so a newer tip always deploys itself.
- **Path mode** (notifications): the commit must be an ancestor of the `main` tip, and no newer commit may change `services/notifications` or `.github/workflows/firebase-notifications.yml`. Editorial merges do not start the notification workflow, so they do not supersede a notification release.
- **Fail closed.** If the tip cannot be resolved or compared, the check fails the job and nothing is deployed.

Firestore has no change detection. An earlier version skipped Firestore when an Actions-cache baseline showed no Firestore change. Actions caches can be evicted, and an older entry can outlive a newer one, so that baseline could skip a revert. An authoritative deploy record would need new storage or wider permissions. Deploying Firestore on every current release costs about 45 seconds and handles missing history, reverted changes, and failed earlier deploys the same way: the current files deploy.

A deploy that is already running is never cancelled. If a newer commit lands while an older deploy runs, the older deploy finishes, and then the newer release deploys over it in order.

`tests/workflow-execution.test.ts` reads each production job's queue mode from the workflow files and models GitHub's queue. It reproduces the displacement under the default single-pending queue. It then checks that, with the workflows' `queue: max`, concurrent merges, delayed promotions and partial reruns of older runs cancel nothing and end with the newest release in Firestore and Hosting. A queue holding more than 100 waiting deploys would cancel new arrivals; production stays on the newest deployed release, and dispatching `promote-verified-artifact` recovers.

### Dedicated Firestore rules workflow

Automatic production Firestore deploys run only from `firebase-hosting.yml` (before Hosting) via reusable `.github/workflows/deploy-firestore.yml`, on every current `main` release. `.github/workflows/firebase-firestore.yml` is `workflow_dispatch` only (manual rules/indexes deploy with emulator tests). It never runs on `push` or pull requests. Both paths share the first-in, first-out Firestore queue and the in-lock freshness check, so a rerun of an older manual run is skipped, and a manual run cannot cancel a release's pending Firestore deploy. The manual path runs its emulator tests in a separate job before the deploy queue.

The deploy command is `firebase deploy --only firestore` with no `--force`. Indexes that are missing from `firestore.indexes.json` are not deleted automatically. Index deletion stays a manual decision.

### Workflow execution matrix

| Event | Verification | Browser suite | Deploys | Notes |
| --- | --- | --- | --- | --- |
| Push to `develop`, open pull request from `develop` | none (`ci.yml` route job only) | none | none | The pull request's own run verifies the same push. |
| Push to `develop`, no open pull request | `ci.yml` → `verify.yml`, once | once | none | Standalone verification. Also the fail-safe when pull requests cannot be listed. |
| Pull request into `main` (same repository), each update | `firebase-hosting.yml` → `verify.yml`, once | when the plan requires it | Hosting preview channel only | The authoritative run. Produces the `site-release-attempt-<n>` artifact and the **Hosting verification** check. A newer update cancels the superseded run. Never Firestore, production Hosting, or notifications. |
| Pull request retargeted to `main` | `firebase-hosting.yml` → `verify.yml`, once | once | Hosting preview channel only | Same as an update. Earlier standalone CI on the same head does not count. |
| Pull request into `main`, title or description edited | none | none | none | `classify` and **Hosting verification** only: re-checks the head's verification without cancelling it. Promotion passes over the run. |
| Pull request into `main`, labels changed | none | none | none | No run. |
| Pull request into `main` (fork) | `firebase-hosting.yml` → `verify.yml`, once | once | none | Forks get verification only. No preview, no deploy credentials, and the artifact is never promoted. |
| Pull request into another branch | `ci.yml` → `verify.yml`, once | once | none | |
| Push to `main` (merge), any change | none | none | Promotion, then Firestore, then production Hosting | Promotes the merged pull request's verified artifact after the provenance checks. Firestore deploys on every current release; a revert deploys like any other change. |
| Push to `main`, notification service change | none in this workflow, plus notification unit tests in `firebase-notifications.yml` | none | Cloud Run only when the notification production gates are set | Notification workflow runs its own tests as its deploy gate. |
| Merge after `main` moved (tested tree differs) | none | none | none | Promotion refuses: that combination was never tested. See [Recovering a missing or rejected artifact](#recovering-a-missing-or-rejected-artifact). |
| Artifact missing, expired, corrupted, tampered, from a failed or untrusted run, or built for other settings | none | none | none | Promotion refuses before anything production changes. |
| Overlapping merges | none | none | the newest only | The older run's `release-gate` sees a newer `main` tip and skips; it queues nothing. |
| Older run's promotion finishes after a newer merge | none | none | the newest only | The older job waits in the first-in, first-out queue without cancelling the newer pending deploy, then skips inside the lock. |
| Re-run of an older workflow run (all or failed jobs) | none | none | none | Superseded commit. Queues without cancelling anything, then skips with a warning. A rerun of the run for the current tip still deploys. |
| Rerun after earlier attempts uploaded artifacts | none | none | that attempt's verified bundle only | See [Run attempts and reruns](#run-attempts-and-reruns). |
| Newer merge lands while an older deploy is running | none | none | older deploy finishes, newer release deploys next | Running deploys are never cancelled. Jobs from the older run that have not started yet re-check freshness inside the lock and skip. |
| Manual Hosting run on `main`, `promote-verified-artifact` | none | none | Promotion, then Firestore, then production Hosting | Retry after a transient failure. |
| Manual Hosting run on `main`, `rebuild-and-verify` + `rebuild main` | `verify.yml`, once (full) | once | Promotion of that run's build, then Firestore, then production Hosting | Explicitly authorized recovery only. A wrong confirmation runs nothing. |
| Manual Firestore run on `main` | `firebase-firestore.yml` runs the rules tests (`run_emulator_tests: true`) before the deploy queue | none | Firestore rules and indexes | Same first-in, first-out queue and in-lock freshness check. |
| Manual notifications run on `main` | notification unit tests | none | Cloud Run only when the notification gates are set | Path-mode freshness check. Gates and dry-run defaults are unchanged. |
| Failed pull request verification | Fails | — | Preview skipped | That run can never be promoted. |
| Scheduled or manual **Full validation** | `full-validation.yml` → `verify.yml` with `force_full` | once | none | Does not deploy and does not replace the pull request verification that promotion reads. |
| Failed Firestore deploy | — | — | Production Hosting skipped | Hosting also requires the deploy step's own `deployed=true` output. The next `main` release, or a rerun of this run while it is still the tip, deploys Firestore again. |
| `main` tip cannot be resolved | — | — | none | Freshness check fails closed. Re-run once GitHub is reachable. |

### Caching

| Cache | Path | Key |
| --- | --- | --- |
| npm (root, `services/notifications`, and `services/mcp`) | setup-node npm cache | lockfiles (`package-lock.json`, `services/notifications/package-lock.json`, `services/mcp/package-lock.json`) |
| Playwright Chromium | `~/.cache/ms-playwright` | `playwright-chromium-<os>-<hash of package-lock.json>`, with a restore prefix for the same OS |
| Firebase emulators | `~/.cache/firebase/emulators` | `firebase-emulators-<os>-<hash of package-lock.json>`, with a restore prefix for the same OS |
| Pinned Firebase CLI | `${RUNNER_TEMP}/firebase-cli` | `firebase-tools-<version>-<os>` |

OS packages for Chromium (`playwright install-deps`) are installed on every run because the browser cache does not include them. A cold cache still works. Each cache is a speed-up, not a dependency. No cache is used as a deployment record.

### Concurrency and recovery

- `ci.yml` (develop pushes and non-main pull requests) uses one group per PR number or branch with `cancel-in-progress: true`. Superseded verification is cancelled. A title or description edit uses its own group and does not cancel that verification. Verification only, so cancelling is safe.
- The verify job in `firebase-hosting.yml` uses one group per PR number with `cancel-in-progress: true` for pull requests into `main`, so only the newest update of a pull request keeps verifying. A cancelled run can never be promoted, and promotion only uses the newest run for the final head. A rebuild recovery uses one group per workflow run (`hosting-verify-release-<run_id>`) and never cancels. A title or description edit uses its own group (`hosting-metadata-<run_id>`), so it never cancels a pull request's verification.
- **Hosting verification** in a verifying run uses one group per run and is never cancelled. Title and description edits share one group per pull request (`hosting-verification-metadata-<number>`), so a newer edit replaces only an older edit's waiting re-check.
- The preview deploy uses one group per PR with `cancel-in-progress: true`. A newer preview replaces it, and a rerun of an older run skips the deploy when the pull request head has moved.
- Production Hosting (`firebase-hosting-live`), production Firestore (`firebase-firestore-live`), and notifications (`firebase-notifications-live`) all use `cancel-in-progress: false` and `queue: max`. A running deploy is never cancelled midway, and a newly queued deploy never cancels a pending one. The groups serialize deploys first in, first out, but do not order them by commit. The in-lock freshness checks do that (see [Release freshness and ordering](#release-freshness-and-ordering)).
- Recovery: re-run the latest `main` run (failed jobs or all jobs), dispatch **Firebase Hosting** on `main` (see [Recovering a missing or rejected artifact](#recovering-a-missing-or-rejected-artifact)), or dispatch **Firebase Firestore** on `main` for a rules-only deploy. To restore an earlier release, revert on `main` through a pull request; a rerun of an older run is skipped as superseded. Never add `--force`.

### Remaining duplication (intentional)

- The first push of a new branch is verified by `ci.yml` if the pull request is opened after the route job has already looked (a few seconds after the push). Open the pull request promptly, or push after opening it, to avoid that one extra run.
- The notification processor's unit tests run in `verify.yml` and again in `firebase-notifications.yml` when notification files change. The notification workflow keeps its own test gate. It is independently authorized and does not depend on the Hosting workflow's result.
- The browser suite builds its own dist with emulator config. The deploy artifact must not contain emulator hooks, so the two cannot share one build.
- Each verify job runs `npm ci`. Rules and browser tests need their own dependencies. The npm cache keeps the cost low.
- The notification container is verified without a push in `verify.yml` and built again for pushing in the deploy job. Passing an image between workflows would need an artifact, which costs more than the build.

### Branch protection and required checks (Scott's decision)

`main` had no branch protection rule and no ruleset when this was written (`gh api repos/hyperfocus/1907.fyi/branches/main/protection` returns 404 and `gh api repos/hyperfocus/1907.fyi/rulesets` returns `[]`), so no check was required before merging. Promotion does not depend on branch protection: it refuses any artifact that does not match. Branch protection stops those refusals before the merge. Each setting needs Scott's approval, and automated contributors must not change them.

Do not require `verify / verify` or any other `verify / …` check. `ci.yml` reports the same names, so standalone CI on the same head satisfies them; that is how PR #49 merged without Hosting verification. Require **Hosting verification** instead. It exists only in the Hosting workflow.

In **Settings → Branches → Add classic branch protection rule** (or edit the rule for `main`):

1. Branch name pattern: `main`.
2. Enable **Require a pull request before merging**. Set required approvals to `0` if no reviewer is available, so the rule blocks direct pushes without blocking a solo maintainer. Direct pushes have no verified artifact.
3. Enable **Require status checks to pass before merging**, then **Require branches to be up to date before merging**. Search for `Hosting verification` and select it with the source **GitHub Actions**. GitHub lists a check in this search only after it has run in the past week, so open or update a pull request into `main` first if it is not listed. Without the up-to-date requirement, a merge after another merge landed is refused at promotion; with it, **Update branch** starts a new verification.
4. Enable **Do not allow bypassing the above settings**, so the rule also applies to administrators. Leave it off only if Scott wants an emergency bypass, and then never merge with a failing check.
5. Leave **Allow force pushes** and **Allow deletions** off.
6. Save.

The same rule through the API, as one command for Scott to run (15368 is the GitHub Actions app, so a check of the same name from another app does not count):

```powershell
@'
{
  "required_status_checks": { "strict": true, "checks": [{ "context": "Hosting verification", "app_id": 15368 }] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
'@ | gh api -X PUT repos/hyperfocus/1907.fyi/branches/main/protection --input -
```

To check afterwards: `gh api repos/hyperfocus/1907.fyi/branches/main/protection --jq '.required_status_checks'` lists `Hosting verification`, and a pull request into `main` shows **Hosting verification** as **Required**.

### Measured cost

Measured on PR #31 runs (December 21, 2026). Runner minutes are rounded up per job, as GitHub bills them.

| Unit | Wall clock | Billed minutes |
| --- | --- | --- |
| Full verification (`static` ≈ 2, `rules` ≈ 3, `browser` ≈ 14–16, aggregate) | ≈ 15–17 min | ≈ 22–24 |
| Preview deploy | < 1 min | 1 |
| Production after merge, previously (full verification + gate + Firestore + Hosting) | ≈ 16–18 min | ≈ 26 |
| Production after merge, now (gate + promote + Firestore + Hosting) | ≈ 2–3 min | ≈ 4 |
| `route` job on develop pushes | seconds | 1 |

For a pull request updated *n* times before merging:

| | Full verifications | Billed minutes (approx.) |
| --- | --- | --- |
| Previous workflows | 2*n* + 1 (develop push, pull request, merge) | 47*n* + 26 |
| This workflow | *n* | 25*n* + 4 |

PR #31 had four updates: 9 full verifications (about 215 billed minutes) before, 4 (about 104) now, which halves the runner minutes. Every update, including a documentation-only one, gets full verification (see [Why every pull request gets full verification](#why-every-pull-request-gets-full-verification)). Merge-to-live time drops from about 17 minutes to about 3.

### Transition to promotion

The pull request that introduces this workflow is verified by the new `verify.yml`, because pull request runs use the workflow files from the merge candidate. So it produces a `site-release-attempt-<n>` artifact with a manifest, and its own merge is the first promotion. If `main` moves before that merge, or that artifact is otherwise refused, follow [Recovering a missing or rejected artifact](#recovering-a-missing-or-rejected-artifact).

A pull request last verified by the previous workflows has only a `site-dist` artifact without provenance, or a `site-release` artifact without an attempt number. Promotion refuses both. Push an update to the pull request so the new verification runs before merging. Runs for `main` commits before this change are unaffected.

### Notification deploy workflow

`.github/workflows/firebase-notifications.yml` is separate from Hosting. It has no `pull_request` trigger. Automatic runs on `main` happen only when `services/notifications/**`, the workflow file, `scripts/notifications-deploy-report.mjs`, `scripts/notifications-exposure-guard.mjs`, or `scripts/notifications-image-isolation.mjs` changes. Editorial and website-only merges do not start it. Manual `workflow_dispatch` always runs. A pull request preview must not deploy Cloud Run or send real notifications. Cloud Run deploy runs only on `main`, only when `NOTIFICATIONS_PRODUCTION_DEPLOY` is the string `true`, and only when the notifications Workload Identity variables are set. A push to `main` also requires `NOTIFICATIONS_DEPLOY_ENABLED=true`. Scott sets those gates. The deploy job sets `deployed=true` only after a ready Cloud Run revision. The report job classifies completed, skipped, and failed deploys. A successful Hosting release does not update the processor. Confirm `GET /health`. Live `firebase.json` may omit notification Cloud Run rewrites, or include both approved `/notifications/v1/test-push` paths after service `notifications-api` exists. CI rejects partial, duplicate, unauthorized, and wrong-destination notification rewrites. The prepared rewrite is `scripts/notifications-hosting-rewrites.json`. The procedure is in [NOTIFICATIONS.md](NOTIFICATIONS.md).

### MCP deploy workflow

`.github/workflows/firebase-mcp.yml` deploys the ChatGPT calendar connector (`mcp-auth` and `mcp`) independently of Hosting. Like the notification workflow it has no `pull_request` trigger, runs automatically on `main` only when the service, the workflow or the website modules it bundles change, uses `queue: max` with freshness checks after the tests and inside the deploy lock, and deploys only when `MCP_PRODUCTION_DEPLOY` is `true` and its own Workload Identity variables are set (a push also needs `MCP_DEPLOY_ENABLED=true`). It deploys with the kill switch on and writes off by default and never changes invoker IAM. Pull requests run the service tests, a container build without pushing, and the emulator end-to-end tests in `verify.yml`. A successful Hosting release does not deploy MCP. The MCP deploy job sets `deployed=true` only after both `mcp-auth` and `mcp` finish deploying. The report job classifies the run from that output as completed, skipped, or failed or potentially partial. A skipped deploy job, or a successful job whose in-lock freshness check skipped Cloud Run, leaves production unchanged. The procedure is in [MCP.md](MCP.md).

### Separate Hosting and Firestore deploy identities (trust boundary)

Preview Hosting credentials must not be able to change production Firestore rules. The setup script prepares two service accounts and two Workload Identity Pools (still one GCP project):

| Identity | WIF pool | Used by | OIDC provider attribute condition |
| --- | --- | --- | --- |
| `firebase-hosting-deploy@…` | `github-actions` | Hosting preview + live Hosting | `workflow_ref.startsWith(…/firebase-hosting.yml@)` including `pull_request` |
| `firebase-firestore-deploy@…` | `github-actions-firestore` | Production Firestore only | Hosting or Firestore workflow refs, but only `push` / `workflow_dispatch` on `refs/heads/main` (no `pull_request`) |

Mitigations:

1. Immutable GitHub repository id `1499321256` and owner id `969214`
2. Separate WIF pools, provider resources, and GitHub variables for Hosting vs Firestore
3. Top-level CEL predicates joined with `&&` (validated by tests via `-PrintAttributeCondition`)
4. Workflow `if` conditions still block forks and require the matching variables
5. Production concurrency serializes live Hosting and live Firestore deploys

Treat merge access to `main` (and the ability to change trusted workflow files) as production deploy access. Do not provision these IAM changes from an automated contributor session.

## Setup procedure (requires approval)

Do **not** run these steps from an automated contributor session without explicit approval. The script can create IAM resources and set GitHub variables; it does not deploy the site or change DNS.

### Prerequisites

1. Firebase project `fyi-7fa4a` (number `314903008502`) exists with classic Hosting site `fyi-7fa4a`.
2. Local `gcloud` is authenticated with permission to administer that project.
3. Local `gh` is authenticated with admin access to `hyperfocus/1907.fyi` (unless you will set GitHub variables by hand).
4. Preview channels are a Firebase Hosting feature and do **not** require Blaze by themselves ([manage hosting resources](https://firebase.google.com/docs/hosting/manage-hosting-resources), [test/preview/deploy](https://firebase.google.com/docs/hosting/test-preview-deploy)). Blaze is already approved for the notification services in [NOTIFICATIONS.md](NOTIFICATIONS.md). Do not enable extra products for Hosting. Hosting storage and transfer still follow [Hosting usage and pricing](https://firebase.google.com/docs/hosting/usage-quotas-pricing).

### Dry run

From the repository root:

```powershell
pwsh -File scripts/setup-firebase-hosting-wif.ps1 -WhatIf
```

Confirm the printed project, site, repository ids, service account, provider resource, APIs, roles, and attribute condition.

### Apply (after approval)

```powershell
pwsh -File scripts/setup-firebase-hosting-wif.ps1
```

The script is idempotent. It:

1. Verifies the gcloud project number is `314903008502`
2. Enables IAM, STS, Resource Manager, Firebase, and Firebase Hosting APIs
3. Creates (or reuses) Hosting SA `firebase-hosting-deploy@fyi-7fa4a.iam.gserviceaccount.com` with `roles/firebasehosting.admin`, `roles/serviceusage.serviceUsageConsumer`, `roles/firebase.viewer`
4. Creates (or reuses) Firestore SA `firebase-firestore-deploy@fyi-7fa4a.iam.gserviceaccount.com` with `roles/firebaserules.admin`, `roles/datastore.indexAdmin`, `roles/serviceusage.serviceUsageConsumer`, `roles/firebase.viewer` (not `roles/firebase.admin`)
5. Creates (or updates) separate Workload Identity Pools `github-actions` (Hosting provider `github`, includes PR) and `github-actions-firestore` (Firestore provider `github-firestore`, main-branch only)
6. Binds each pool’s `principalSet` for `attribute.repository_id/1499321256` as `roles/iam.workloadIdentityUser` on the matching SA
7. Sets GitHub repository variables:
   - `GCP_WORKLOAD_IDENTITY_PROVIDER` — Hosting provider resource
   - `FIREBASE_DEPLOY_SERVICE_ACCOUNT` — Hosting SA email
   - `GCP_FIRESTORE_WORKLOAD_IDENTITY_PROVIDER` — Firestore provider resource
   - `FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT` — Firestore SA email
   - `FIREBASE_PROJECT_ID` — `fyi-7fa4a`
   - `FIREBASE_HOSTING_SITE` — `fyi-7fa4a`

Use `-SkipGitHubVariables` if you will set the GitHub variables yourself.

### Verify deploys

1. Open a pull request from this repository into `main` and confirm the preview channel comment appears.
2. Merge to `main` (or run **Firebase Hosting** → **Run workflow** on `main`) and confirm the live site updates.
3. In Hosting, connect the custom domain `1907.fyi` and accept the DNS records at the registrar. Do not change DNS from this repository.

## Authentication and Firestore (requires approval)

Do **not** enable these products or deploy rules from an automated contributor session without explicit approval. Blaze is approved for the notification stack in [NOTIFICATIONS.md](NOTIFICATIONS.md). That approval does not add products to this Hosting and Firestore checklist. Scott still approves each provisioning step.

### Exact Firebase console prerequisites

In [Firebase console](https://console.firebase.google.com/) → project **`fyi-7fa4a`**:

1. **Authentication → Get started** (if unused) → **Sign-in method → Google → Enable → Save**.
2. **Authentication → Settings → Authorized domains** — ensure at least:
   - `localhost`
   - `1907.fyi`
   - `fyi-7fa4a.web.app` / `fyi-7fa4a.firebaseapp.com`
   - Hosting preview domains as needed (`*.web.app`)
3. **Build → Firestore Database → Create database**
   - Start in **production mode** (rules are deployed from this repository; do not leave open test rules in production).
   - Choose a location (for example `nam5`); record it. This is a one-time cloud change and needs approval.
4. **Project settings → Your apps → Add app → Web** (if no web app exists). Copy the firebaseConfig object.
5. **Google Cloud Console** → APIs & Services → Credentials → browser API key for that web app → Application restrictions → **HTTP referrers**, for example:
   - `https://1907.fyi/*`
   - `https://*.web.app/*`
   - `http://localhost:*`
   - `http://127.0.0.1:*`

### GitHub repository Variables (public web config)

Set these as **repository Variables** (Settings → Secrets and variables → Actions → Variables), not secrets. They are public client values:

| Variable | Example |
| --- | --- |
| `PUBLIC_FIREBASE_API_KEY` | from web app config |
| `PUBLIC_FIREBASE_AUTH_DOMAIN` | `fyi-7fa4a.firebaseapp.com` |
| `PUBLIC_FIREBASE_PROJECT_ID` | `fyi-7fa4a` |
| `PUBLIC_FIREBASE_STORAGE_BUCKET` | `fyi-7fa4a.firebasestorage.app` |
| `PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | from web app config |
| `PUBLIC_FIREBASE_APP_ID` | from web app config |
| `PUBLIC_ORGANIZATION_OPERATIONS` | `true` to build the organization screens (including `/admin/leadership/`); unset or empty otherwise |
| `PUBLIC_MCP_AUTH_URL` | `https://mcp-auth-314903008502.us-central1.run.app` once the ChatGPT connector is provisioned ([MCP.md](MCP.md)); unset hides the connected-apps pages. Recorded in release provenance like the values above |

`.github/workflows/ci.yml` and `firebase-hosting.yml` pass those variables into the reusable `verify.yml` workflow as `workflow_call` inputs. Astro reads them through explicit `import.meta.env.PUBLIC_FIREBASE_*` and `import.meta.env.PUBLIC_ORGANIZATION_OPERATIONS` references at build time. Builds without the Firebase values still publish the public site; `/account/` and `/admin/` show an unconfigured state. `PUBLIC_ORGANIZATION_OPERATIONS` is not a security control: Firestore rules still refuse every organization write until `organizationSettings/control.enabled` is true ([ORGANIZATION.md](ORGANIZATION.md#release-controls)). Changing it changes the recorded build configuration, so the next release must come from a pull request verified with the new value.

Locally, copy `.env.example` to `.env` (never commit `.env`).

### Deploy Firestore rules separately from Hosting

Production CI deploys Firestore with `--only firestore` before live Hosting so public calendar and volunteer reads match the new shell (rules and indexes for `calendarEvents`, `volunteerOpportunities`, registrations, and audits). Preview Hosting jobs never run that step.

**IAM prerequisites (owner approval required before granting):** create/update the dedicated Firestore deploy SA and `github-firestore` OIDC provider via `scripts/setup-firebase-hosting-wif.ps1` after approval. Preview Hosting must keep using the Hosting-only identity. Do not provision IAM from an automated contributor session.

After approval, from a machine with Firebase CLI access to `fyi-7fa4a`:

```bash
firebase deploy --only firestore:rules --project fyi-7fa4a
firebase deploy --only firestore:indexes --project fyi-7fa4a
# or both:
firebase deploy --only firestore --project fyi-7fa4a
```

Hosting deploys remain:

```bash
firebase deploy --only hosting --project fyi-7fa4a
```

The GitHub Hosting **production** job stays `--only hosting`. The Firestore job in `firebase-hosting.yml` is the automated path that changes rules or indexes; `firebase-firestore.yml` is manual (`workflow_dispatch`) only. Preview workflows must never modify production Firestore.

### Leadership portraits: Cloud Storage (requires approval)

Leadership directory portraits ([ORGANIZATION.md](ORGANIZATION.md#leadership-directory)) need Cloud Storage. Nothing in CI enables Storage, deploys `storage.rules` or uploads anything. CI deploys stay `--only hosting` and `--only firestore`, so a change to `storage.rules` needs its own approved manual deploy (step 3).

**Status (23 December 2026).** Scott approved Cloud Storage and steps 1 to 3 are done: the default bucket is `fyi-7fa4a.firebasestorage.app` in `US-EAST1`, the repository Variable matches it, the reviewed `storage.rules` is released to that bucket, and the Storage service agent holds the Firebase Rules Firestore Service Agent role. `organizationSettings/control.enabled` is `true` and the `PUBLIC_ORGANIZATION_OPERATIONS` repository Variable is `true`. Step 6 releases the live directory.

**Expected cost.** About ten portraits of roughly 50 to 150 KB each, plus page views, which is far inside the Cloud Storage always-free allowance for a US default bucket. That allowance is 5 GB-months of storage, 5,000 Class A and 50,000 Class B operations, and 100 GB of North America egress a month; check current figures on [Cloud Storage pricing](https://cloud.google.com/storage/pricing). Storage rules read Firestore for each upload, administrator read and public portrait request. These are billed as ordinary Firestore document reads (one or two per request) and fall within the Firestore free daily reads at this site's traffic. Expected monthly cost: $0.

**Steps, after approval.** These are run by Scott or with his explicit approval:

1. **Build → Storage → Get started** in project `fyi-7fa4a`. Start in production mode and choose a US location that qualifies for the free tier (for example `us-east1`). Record the default bucket name. New projects use `fyi-7fa4a.firebasestorage.app`; older ones use `fyi-7fa4a.appspot.com`.
2. Set the `PUBLIC_FIREBASE_STORAGE_BUCKET` repository Variable to that bucket name.
3. Deploy the Storage rules:

   ```bash
   firebase deploy --only storage --project fyi-7fa4a
   ```

   `storage.rules` uses Firestore lookups (`firestore.get`). On the first deploy, the Firebase CLI asks to grant the Storage service agent the **Firebase Rules Firestore Service Agent** role. Approve that one IAM grant; nothing else changes.
4. Apply the bucket CORS policy ([Portrait storage CORS](#portrait-storage-cors-requires-approval)).
5. Enable the organization release control and build flag as in [ORGANIZATION.md](ORGANIZATION.md#initial-publication). Then import, review and publish entries on `/admin/leadership/`.
6. In a reviewed pull request, merged only after step 5 is verified, switch `LEADERSHIP_ROSTER_RELEASE` to `live` and empty `leadership-roster.yaml`. Once that release is deployed, the public directory shows only published entries.

The Hosting CSP already allows `https://*.googleapis.com` in `connect-src`, and `https://firebasestorage.googleapis.com` and `blob:` (for the administrator preview) in `img-src`. Locally, `npm run emulators`, `npm run test:rules` and `npm run test:browser` start the Storage emulator on port 9199.

#### Portrait storage CORS (requires approval)

The administrator preview and **Publish** both download the staged portrait in the browser with the Storage SDK (`getBytes`). Browsers only hand that response to the page when the bucket answers with `Access-Control-Allow-Origin`, and a Cloud Storage bucket sends it only when it has a CORS policy. New buckets have none, and the emulator always allows every origin, so tests cannot catch a missing policy.

**Status (24 December 2026).** Scott approved `storage-cors.json`, and it is applied to `fyi-7fa4a.firebasestorage.app`. Before that the bucket had no CORS policy, so on `https://1907.fyi` every staged-portrait download was blocked:

- the preview showed no photo;
- publishing an entry with a photo stopped before anything public changed.

After the change, an authorized staged-portrait download sent with `Origin: https://1907.fyi` returns `Access-Control-Allow-Origin: https://1907.fyi`, and the browser's preflight succeeds. An unlisted origin gets no `Access-Control-Allow-Origin`.

Uploads, entries without photos and the public `<img>` portraits never needed CORS. If a download fails, the administrator screen names the failed step and the Firebase code (usually `storage/retry-limit-exceeded`) beside the preview and **Publish**. **Try again** reloads the preview without reloading the page.

**Change.** `storage-cors.json` allows `GET` and `HEAD` from the production origins only. It grants no access by itself: every download still needs a Firebase Authentication token, and Storage rules decide it. To re-apply or inspect it:

```bash
gcloud storage buckets update gs://fyi-7fa4a.firebasestorage.app --cors-file=storage-cors.json --project=fyi-7fa4a
gcloud storage buckets describe gs://fyi-7fa4a.firebasestorage.app --format="default(cors_config)" --project=fyi-7fa4a
```

The policy can take a few minutes to apply. Hosting preview channels (`fyi-7fa4a--*.web.app`) are not listed, so the administrator photo preview works only on production origins. Bucket CORS cannot match a wildcard subdomain, and allowing every origin is not needed.

**Verify.** Open `/admin/leadership/` on `https://1907.fyi`, select an entry with a photo and confirm the preview shows it with no error beside it. Publish it: the message beside **Publish** should start with “Published with the photo”.

What happens next depends on `LEADERSHIP_ROSTER_RELEASE`:

- **`static`** (before the live release): the public page keeps showing the reviewed roster without photos. The administrator screen says so in a note at the top and in every publishing message. The check is that `organizationPublicLeaders/{slot}.portraitPath` names the portrait and that the portrait URL loads signed out.
- **`live`** (current): the public directory shows the portrait.

To undo the change, run `gcloud storage buckets update gs://fyi-7fa4a.firebasestorage.app --clear-cors`.

### Administrator bootstrap and recovery (no self-service elevation)

New Google accounts always create `users/{uid}` with `role: "member"`. Deleting an Authentication user does **not** automatically delete the Firestore profile (and the reverse is also true).

Browser clients and `/admin/users/` can move accounts among `member`, `volunteer-organizer`, and `event-publisher` only. They cannot grant or remove `administrator`. Use this bootstrap path to appoint or recover an administrator.

To appoint the first administrator (or recover when no administrator can sign in):

1. Sign in once on the live or preview site so the member profile exists.
2. Authenticate with Application Default Credentials — do **not** download a permanent service-account JSON key:

```bash
gcloud auth application-default login
gcloud config set project fyi-7fa4a
```

3. Run with an explicit production project (required):

```bash
node scripts/bootstrap-admin.mjs --email you@example.com --confirm --project fyi-7fa4a
```

The script prints the resolved identity and project, refuses mixed emulator/production environments, and refuses `--project fyi-7fa4a` while emulator hosts are set. It bypasses client security rules via the Admin SDK; keep it off shared machines and do not commit credentials.

Against emulators (both hosts required):

```bash
# terminal 1
npm run emulators

# terminal 2 (PowerShell)
$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099'
node scripts/bootstrap-admin.mjs --email you@example.com --confirm --project demo-1907-fyi
```

In-portal role changes write append-only `userRoleAudits` entries. Bootstrap promotions do not create those client audit documents; treat bootstrap as a break-glass path and record the operator action outside Firestore when needed.

### Website role assignment workflow

1. Sign in as an administrator and open `/admin/users/`.
2. Search loaded accounts, filter by role, and sort as needed. Name/email search applies only to rows already loaded; role filters are applied in Firestore per page.
3. Select a non-administrator account. Administrator accounts and your own account stay read-only.
4. Choose a proposed role, enter a short reason, review permissions gained/removed, and confirm.
5. The signed-in member’s profile listener updates navigation and admin access without another sign-in. Preview Hosting blocks role writes; use emulators for write testing.

### Emulator tests

```bash
npm run test:rules
npm run test:browser
```

Both require Java for the Firestore and Storage emulators. `test:browser` builds with `PUBLIC_FIREBASE_USE_EMULATORS=true`, serves `dist/` via Astro preview, and runs Playwright against the Auth, Firestore and Storage emulators. CI installs Temurin and Chromium before those scripts.

## Manual checklist: privacy, terms, and Google sign-in readiness

Complete these items manually before treating Google sign-in as production-ready. This checklist does **not** claim Google approval. Console changes, OAuth branding submission, and mailbox setup stay manual. Do not add OAuth scopes beyond the default Google identity used by Firebase Authentication.

References:

- [OAuth API verification / brand verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)
- [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)

Checklist for Scott:

1. **support@1907.fyi** — Confirm the mailbox receives mail and that replies are monitored. Google’s brand verification and support-email fields should use this address only after delivery works.
2. **Google support email eligibility** — In Google Cloud / OAuth consent branding, confirm `support@1907.fyi` is accepted as the support email (domain-owned address, not a personal Gmail).
3. **Domain ownership** — Confirm `1907.fyi` ownership in Google Search Console or the Cloud Console verification method Google requires for the OAuth brand.
4. **Public homepage** — After deploy, open `https://1907.fyi/` signed out and confirm the site purpose copy and working links to `/about/privacy/` and `/about/terms/`.
5. **Privacy and Terms pages** — Open both URLs signed out (phone-width and desktop). Confirm `mailto:support@1907.fyi`, readable layout without Firebase, footer links, and About policy cards.
6. **OAuth web client redirect URI** — In Google Cloud Credentials for the Firebase/web OAuth client, confirm the authorized redirect URIs match Firebase Auth for this project (including `https://fyi-7fa4a.firebaseapp.com/__/auth/handler` and any console-listed handlers). Do not invent extra redirect paths in this repository.
7. **Firebase authorized domains** — Authentication → Settings → Authorized domains includes `1907.fyi`, `localhost`, and the Firebase Hosting domains for this project.
8. **Build `authDomain`** — Confirm GitHub variable / production build `PUBLIC_FIREBASE_AUTH_DOMAIN` matches the authorized Auth domain (typically `fyi-7fa4a.firebaseapp.com`).
9. **Branding submission** — If Google requires brand verification for the production OAuth consent screen, submit it from the Cloud Console after the public Privacy Policy and Terms of Service URLs are live. Keep that submission out of automated contributor sessions.

## Local deploys

Local `firebase deploy` is not part of the normal path. Prefer the GitHub Actions Hosting workflow after a pull request lands on `main`. Deploy Firestore rules only after explicit approval, using `--only firestore` as above.
