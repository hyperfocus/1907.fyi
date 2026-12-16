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
- `/_astro/**` is cached for a year and marked immutable. Those files are fingerprinted.
- Content-Security-Policy allows Pagefind’s WebAssembly with `'wasm-unsafe-eval'` only. It does not allow unrestricted `'unsafe-eval'`.
- `**/gha-creds-*.json` is ignored so a Workload Identity Federation credential file written into the workspace is never uploaded with the site.

`.firebaserc` sets the default project to `fyi-7fa4a`. Do not commit a service-account key, a token, or a `.env` file.

### CI (shared verify)

`.github/workflows/verify.yml` is the single verification workflow: typecheck, lint, test, build, and `npm run test:links` (including service-worker precache checks and Hosting-equivalent header checks for search and `sw.js`). It uploads `dist/` as the `site-dist` artifact.

`.github/workflows/ci.yml` calls that reusable workflow on pull requests and on pushes to `main` and `develop`. It does not deploy.

### Hosting deploy workflow

`.github/workflows/firebase-hosting.yml` calls the same `verify.yml` reusable workflow, then deploys only after verification succeeds.

| Trigger | What runs |
| --- | --- |
| Pull request into `main` from `hyperfocus/1907.fyi` | Verify → temporary Hosting preview channel `pr-<number>` → PR comment |
| Push to `main` | Verify → live Hosting |
| Manual `workflow_dispatch` on `main` | Verify → live Hosting |

Authentication uses [google-github-actions/auth@v3](https://github.com/google-github-actions/auth) with Workload Identity Federation and service-account impersonation (`create_credentials_file` / ADC). The credentials-file path does **not** use a `token_lifetime` input (that input is not supported on auth@v3; access-token lifetime only applies when `token_format: access_token`). Deploys use **firebase-tools@14.12.0**. Channel deploy flags validated for that version: `hosting:channel:deploy <id> --expires --project --non-interactive --json` (site comes from `firebase.json`; there is no `--site` flag on channel deploy). Live deploy: `firebase deploy --only hosting --project --non-interactive`.

Security controls:

- Workflow default permissions are empty; each job grants only what it needs.
- Deploy jobs request `id-token: write` only when they authenticate.
- Preview deploy runs only when `github.event.pull_request.head.repo.full_name == github.repository`, so fork pull requests never reach auth or deploy.
- Preview and production deploy jobs stay skipped until repository variables `GCP_WORKLOAD_IDENTITY_PROVIDER` and `FIREBASE_DEPLOY_SERVICE_ACCOUNT` are set.
- Production uses concurrency group `firebase-hosting-live` with `cancel-in-progress: false` so overlapping live deploys queue instead of racing.

The workflow does not merge pull requests.

### Shared Hosting identity trust boundary

Preview channels and the live channel use the **same** Google service account in project `fyi-7fa4a`. A second GCP project is intentionally not introduced at this stage.

That means anyone who can run the trusted `Firebase Hosting` workflow with a successful WIF exchange can deploy either a preview channel or the live site if they can change the workflow commands. Mitigations in place now:

1. OIDC attribute condition limited to immutable GitHub repository id `1499321256` and owner id `969214`
2. Condition requires `assertion.workflow_ref.startsWith('hyperfocus/1907.fyi/.github/workflows/firebase-hosting.yml@')` (file path + ref, not the mutable workflow display name)
3. Condition allows only `pull_request`, or `push`/`workflow_dispatch` on `refs/heads/main`
4. Top-level CEL predicates are joined with `&&` (validated by tests via `-PrintAttributeCondition`)
5. Workflow job `if` conditions still block forks and require WIF variables
6. Production concurrency serializes live deploys

Treat merge access to `main` (and the ability to change `.github/workflows/firebase-hosting.yml`) as production deploy access. Split preview vs production identities only when a later increment introduces a second service account in this same project—not a second GCP project.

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
4. Grants `roles/firebasehosting.admin`, `roles/serviceusage.serviceUsageConsumer`, and `roles/firebase.viewer`
5. Creates (or updates) Workload Identity Pool `github-actions` and OIDC provider `github` with the hardened `&&`-joined attribute condition above (`workflow_ref` + immutable ids + trusted events)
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

## Local deploys

Local `firebase deploy` is not part of the normal path. Prefer the GitHub Actions workflow after a pull request lands on `main`.
