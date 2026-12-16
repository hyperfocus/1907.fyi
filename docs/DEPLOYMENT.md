# Deployment

1907.fyi is a static site. Production hosting is classic Firebase Hosting, not Firebase App Hosting. There is no `apphosting.yaml`, no Cloud Run service, and no server runtime.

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

`.github/workflows/verify.yml` is the single verification workflow: typecheck, lint, unit tests, Firebase Emulator Suite rules tests, Playwright browser tests against Auth/Firestore emulators, configured and unconfigured production builds (plus a deploy-artifact assertion that rejects emulator hooks), and `npm run test:links` (including service-worker precache checks and Hosting-equivalent header checks for search and `sw.js`). Callers pass `PUBLIC_FIREBASE_*` repository **variables** as `workflow_call` inputs. Browser tests always force project `demo-1907-fyi` via `scripts/emulator-browser-env.mjs` and ignore production variables so emulator config cannot leak into the Hosting artifact. It uploads `dist/` as the `site-dist` artifact.

`.github/workflows/ci.yml` calls that reusable workflow on pull requests and on pushes to `main` and `develop`. It does not deploy.

### Hosting deploy workflow

`.github/workflows/firebase-hosting.yml` calls the same `verify.yml` reusable workflow, then deploys only after verification succeeds.

| Trigger | What runs |
| --- | --- |
| Pull request into `main` from `hyperfocus/1907.fyi` | Verify → temporary Hosting preview channel `pr-<number>` → PR comment (Hosting only; never Firestore) |
| Push to `main` | Verify → production Firestore rules/indexes → live Hosting |
| Manual `workflow_dispatch` on `main` | Verify → production Firestore rules/indexes → live Hosting |

Authentication uses [google-github-actions/auth@v3](https://github.com/google-github-actions/auth) with Workload Identity Federation and service-account impersonation (`create_credentials_file` / ADC). The credentials-file path does **not** use a `token_lifetime` input (that input is not supported on auth@v3; access-token lifetime only applies when `token_format: access_token`). Deploys use **firebase-tools@14.12.0**. Channel deploy flags validated for that version: `hosting:channel:deploy <id> --expires --project --non-interactive --json` (site comes from `firebase.json`; there is no `--site` flag on channel deploy). Live Hosting: `firebase deploy --only hosting --project --non-interactive`. Production Firestore (before Hosting): `firebase deploy --only firestore --project --non-interactive`.

Security controls:

- Workflow default permissions are empty; each job grants only what it needs.
- Deploy jobs request `id-token: write` only when they authenticate.
- Preview deploy runs only when `github.event.pull_request.head.repo.full_name == github.repository`, so fork pull requests never reach auth or deploy.
- Preview and production deploy jobs stay skipped until repository variables `GCP_WORKLOAD_IDENTITY_PROVIDER` and `FIREBASE_DEPLOY_SERVICE_ACCOUNT` are set.
- Preview channels never modify production Firestore rules or indexes.
- Preview Hosting still uses production Firebase web config for Auth/Firestore. Browser tests and local emulator work use project `demo-1907-fyi` so emulator traffic cannot write production event records. Do not point preview smoke tests at production while signed in as a publisher unless that write is intentional.
- Production Hosting uses concurrency group `firebase-hosting-live`; production Firestore uses `firebase-firestore-live`. Both set `cancel-in-progress: false`.

The workflow does not merge pull requests.

### Dedicated Firestore rules workflow

`.github/workflows/firebase-firestore.yml` deploys rules and indexes on pushes to `main` that touch Firestore config (and on manual `workflow_dispatch`). It never runs on pull requests. It verifies rules in emulators first, then deploys with the same WIF variables and service account pattern as Hosting. Prefer this path for rules-only changes; Hosting production still waits on a successful Firestore deploy when the full site ships.

### Shared deploy identity trust boundary

Preview channels, live Hosting, and production Firestore use the **same** Google service account in project `fyi-7fa4a`. A second GCP project is intentionally not introduced at this stage.

That means anyone who can run a trusted deploy workflow with a successful WIF exchange can deploy either a preview channel, live Hosting, or Firestore rules if they can change the workflow commands. Mitigations in place now:

1. OIDC attribute condition limited to immutable GitHub repository id `1499321256` and owner id `969214`
2. Condition requires `workflow_ref.startsWith` for `hyperfocus/1907.fyi/.github/workflows/firebase-hosting.yml@` or `…/firebase-firestore.yml@` (file path + ref, not the mutable workflow display name)
3. Condition allows only `pull_request`, or `push`/`workflow_dispatch` on `refs/heads/main`
4. Top-level CEL predicates are joined with `&&` (validated by tests via `-PrintAttributeCondition`)
5. Workflow job `if` conditions still block forks and require WIF variables; Firestore preview deploys are impossible because neither workflow exposes them
6. Production concurrency serializes live Hosting and live Firestore deploys

Treat merge access to `main` (and the ability to change the trusted workflow files) as production deploy access. Split preview vs production identities only when a later increment introduces a second service account in this same project—not a second GCP project.

## Setup procedure (requires approval)

Do **not** run these steps from an automated contributor session without explicit approval. The script can create IAM resources and set GitHub variables; it does not deploy the site or change DNS.

### Prerequisites

1. Firebase project `fyi-7fa4a` (number `314903008502`) exists with classic Hosting site `fyi-7fa4a`.
2. Local `gcloud` is authenticated with permission to administer that project.
3. Local `gh` is authenticated with admin access to `hyperfocus/1907.fyi` (unless you will set GitHub variables by hand).
4. Preview channels are a Firebase Hosting feature and do **not** require upgrading to Blaze by themselves ([manage hosting resources](https://firebase.google.com/docs/hosting/manage-hosting-resources), [test/preview/deploy](https://firebase.google.com/docs/hosting/test-preview-deploy)). Stay on Spark unless Hosting storage or transfer exceeds the no-cost quotas described in [Hosting usage and pricing](https://firebase.google.com/docs/hosting/usage-quotas-pricing).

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
3. Creates (or reuses) service account `firebase-hosting-deploy@fyi-7fa4a.iam.gserviceaccount.com`
4. Grants least-privilege deploy roles: `roles/firebasehosting.admin`, `roles/firebaserules.admin`, `roles/datastore.indexAdmin`, `roles/serviceusage.serviceUsageConsumer`, and `roles/firebase.viewer` (not `roles/firebase.admin`)
5. Creates (or updates) Workload Identity Pool `github-actions` and OIDC provider `github` with the hardened `&&`-joined attribute condition above (Hosting + Firestore workflow paths, immutable ids, trusted events)
6. Binds `principalSet` for `attribute.repository_id/1499321256` as `roles/iam.workloadIdentityUser` on the deploy service account
7. Sets GitHub repository variables:
   - `GCP_WORKLOAD_IDENTITY_PROVIDER` — `projects/314903008502/locations/global/workloadIdentityPools/github-actions/providers/github`
   - `FIREBASE_DEPLOY_SERVICE_ACCOUNT` — `firebase-hosting-deploy@fyi-7fa4a.iam.gserviceaccount.com`
   - `FIREBASE_PROJECT_ID` — `fyi-7fa4a`
   - `FIREBASE_HOSTING_SITE` — `fyi-7fa4a`

Use `-SkipGitHubVariables` if you will set the GitHub variables yourself.

### Verify deploys

1. Open a pull request from this repository into `main` and confirm the preview channel comment appears.
2. Merge to `main` (or run **Firebase Hosting** → **Run workflow** on `main`) and confirm the live site updates.
3. In Hosting, connect the custom domain `1907.fyi` and accept the DNS records at the registrar. Do not change DNS from this repository.

## Authentication and Firestore (requires approval)

Do **not** enable these products or deploy rules from an automated contributor session without explicit approval. Stay on the Spark plan unless a documented quota or product requirement mandates Blaze.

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
| `PUBLIC_FIREBASE_STORAGE_BUCKET` | `fyi-7fa4a.appspot.com` |
| `PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | from web app config |
| `PUBLIC_FIREBASE_APP_ID` | from web app config |

`.github/workflows/ci.yml` and `firebase-hosting.yml` pass those variables into the reusable `verify.yml` workflow as `workflow_call` inputs. Astro reads them through explicit `import.meta.env.PUBLIC_FIREBASE_*` references at build time. Builds without them still publish the public site; `/account/` and `/admin/` show an unconfigured state.

Locally, copy `.env.example` to `.env` (never commit `.env`).

### Deploy Firestore rules separately from Hosting

Production CI deploys Firestore with `--only firestore` before live Hosting so public event reads match the new shell. Preview Hosting jobs never run that step.

**IAM prerequisites (owner approval required before granting):** the deploy service account needs `roles/firebaserules.admin` and `roles/datastore.indexAdmin` in addition to the existing Hosting roles. Re-run `scripts/setup-firebase-hosting-wif.ps1` only after approval so the WIF attribute condition also trusts `firebase-firestore.yml` and those roles are applied. Do not provision IAM from an automated contributor session.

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

The GitHub Hosting **production** job stays `--only hosting`. The separate Firestore job (in `firebase-hosting.yml` and `firebase-firestore.yml`) is the only automated path that changes rules or indexes. Preview workflows must never modify production Firestore.

### Administrator bootstrap (no self-service elevation)

New Google accounts always create `users/{uid}` with `role: "member"`. Deleting an Authentication user does **not** automatically delete the Firestore profile (and the reverse is also true).

To appoint the first administrator:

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

The script prints the resolved identity and project, refuses mixed emulator/production environments, and refuses `--project fyi-7fa4a` while emulator hosts are set.

Against emulators (both hosts required):

```bash
# terminal 1
npm run emulators

# terminal 2 (PowerShell)
$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099'
node scripts/bootstrap-admin.mjs --email you@example.com --confirm --project demo-1907-fyi
```

Only existing administrators (or this bootstrap path) may change roles. The `/admin/users/` page does not offer self-serve promotion.

### Emulator tests

```bash
npm run test:rules
npm run test:browser
```

Both require Java for the Firestore emulator. `test:browser` builds with `PUBLIC_FIREBASE_USE_EMULATORS=true`, serves `dist/` via Astro preview, and runs Playwright against Auth/Firestore emulators. CI installs Temurin and Chromium before those scripts.

## Local deploys

Local `firebase deploy` is not part of the normal path. Prefer the GitHub Actions Hosting workflow after a pull request lands on `main`. Deploy Firestore rules only after explicit approval, using `--only firestore` as above.
