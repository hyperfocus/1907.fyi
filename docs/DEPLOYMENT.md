# Deployment

1907.fyi is a static site. Production hosting is classic Firebase Hosting, not Firebase App Hosting. There is no `apphosting.yaml`, no Cloud Run service, and no server runtime.

The production domain is `https://1907.fyi`. The Firebase project ID and Hosting site ID are both `fyi-7fa4a` (project number `314903008502`). Those identifiers are recorded in `.firebaserc` and `firebase.json`. This repository still does not create cloud resources, change DNS, or run `firebase deploy` from a contributor machine.

## What is already configured

`firebase.json` points Hosting at Astro’s `dist/` directory and names the Hosting site `fyi-7fa4a`.

- `trailingSlash` and `cleanUrls` match Astro, so `/calendar/` is the built `calendar/index.html`.
- There is no rewrite to `index.html`. A rewrite would hide Astro’s real routes.
- `dist/404.html` is Astro’s not-found page. Firebase Hosting serves that file for unknown paths.
- The default cache header is `no-cache`, which covers HTML, the sitemap, and other pages that change when content changes.
- `/sw.js`, `/pagefind/**`, and `**/*.ics` stay `no-cache` so a new service worker, search index, or calendar file is not stuck behind a long cache.
- `/_astro/**` is cached for a year and marked immutable. Those files are fingerprinted.
- `**/gha-creds-*.json` is ignored so a Workload Identity Federation credential file written into the workspace is never uploaded with the site.

`.firebaserc` sets the default project to `fyi-7fa4a`. Do not commit a service-account key, a token, or a `.env` file.

GitHub Actions CI (`.github/workflows/ci.yml`) runs on pull requests and on pushes to `main` and `develop`. It typechecks, lints, tests, builds, and checks links. It does not deploy.

`.github/workflows/firebase-hosting.yml` is the deploy workflow. It authenticates with [Workload Identity Federation](https://github.com/google-github-actions/auth) through `google-github-actions/auth@v3`, then deploys with `FirebaseExtended/action-hosting-deploy` using Application Default Credentials. There is no `FIREBASE_SERVICE_ACCOUNT` JSON secret and no permanent service-account key in GitHub. Both jobs are skipped until the repository variables `GCP_WORKLOAD_IDENTITY_PROVIDER` and `FIREBASE_DEPLOY_SERVICE_ACCOUNT` are set. Pull requests then get a Hosting preview channel after a full build. A push to `main` deploys the live channel. The workflow does not merge pull requests.

## Remaining setup

Do these in Google Cloud, the Firebase console, and GitHub. Do not put long-lived credentials in the repository.

1. In Google Cloud project `fyi-7fa4a` (number `314903008502`), create a Workload Identity Pool and a GitHub Actions OIDC provider for this repository. Prefer binding the pool to a dedicated deploy service account rather than granting roles directly to a `principalSet`.
2. Grant that service account the Firebase Hosting Admin role (and any related roles required by the Hosting deploy action). Do **not** download or store a service-account JSON key.
3. Set the GitHub repository variables:
   - `GCP_WORKLOAD_IDENTITY_PROVIDER` — full provider resource name, for example `projects/314903008502/locations/global/workloadIdentityPools/…/providers/…`
   - `FIREBASE_DEPLOY_SERVICE_ACCOUNT` — the deploy service account email, for example `firebase-hosting-deploy@fyi-7fa4a.iam.gserviceaccount.com`
4. Confirm a pull request opens a preview URL, and that a merge to `main` is what updates the live site.
5. In Hosting, connect the custom domain `1907.fyi` and accept the DNS records at the registrar. Do not change DNS from this repository.

Preview channels require the Blaze plan. The Spark plan can serve the live site, but it will not create the pull-request previews.

The live site should be deployed only from `main` after a pull request lands. Local `firebase deploy` is not part of the normal path, and this repository does not run it.
