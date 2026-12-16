# Deployment

1907.fyi is a static site. Production hosting is classic Firebase Hosting, not Firebase App Hosting. There is no `apphosting.yaml`, no Cloud Run service, and no server runtime.

The production domain is `https://1907.fyi`. The Firebase project ID is not in this repository yet. It will be supplied separately. Until then, nothing here creates a cloud project or deploys the site.

## What is already configured

`firebase.json` points Hosting at Astro’s `dist/` directory.

- `trailingSlash` and `cleanUrls` match Astro, so `/calendar/` is the built `calendar/index.html`.
- There is no rewrite to `index.html`. A rewrite would hide Astro’s real routes.
- `dist/404.html` is Astro’s not-found page. Firebase Hosting serves that file for unknown paths.
- The default cache header is `no-cache`, which covers HTML, the sitemap, and other pages that change when content changes.
- `/sw.js`, `/pagefind/**`, and `**/*.ics` stay `no-cache` so a new service worker, search index, or calendar file is not stuck behind a long cache.
- `/_astro/**` is cached for a year and marked immutable. Those files are fingerprinted.

`.firebaserc` still says `set-firebase-project-id`. Replace that placeholder with the real project ID when the project exists. Do not commit a service-account key, a token, or a `.env` file.

GitHub Actions CI (`.github/workflows/ci.yml`) runs on pull requests and on pushes to `main` and `develop`. It typechecks, lints, tests, builds, and checks links. It does not deploy.

`.github/workflows/firebase-hosting.yml` is the deploy workflow. Both jobs are skipped until the `FIREBASE_PROJECT_ID` repository variable is set. Pull requests then get a Hosting preview channel. A push to `main` deploys the live channel. The workflow does not merge pull requests.

## Remaining setup

Do these in the Firebase console and in GitHub. Do not put the resulting secrets in the repository.

1. Create or select the Firebase project whose ID will be provided, and enable Hosting. This is classic Hosting.
2. Put that project ID in `.firebaserc` in place of `set-firebase-project-id`, and set the GitHub repository variable `FIREBASE_PROJECT_ID` to the same ID.
3. Create a Google service account with the Firebase Hosting Admin role. Download its JSON key once.
4. Add that JSON as the GitHub secret `FIREBASE_SERVICE_ACCOUNT`.
5. Confirm a pull request opens a preview URL, and that a merge to `main` is what updates the live site.
6. In Hosting, connect the custom domain `1907.fyi` and accept the DNS records at the registrar. Do not change DNS from this repository.

Preview channels require the Blaze plan. The Spark plan can serve the live site, but it will not create the pull-request previews.

The live site should be deployed only from `main` after a pull request lands. Local `firebase deploy` is not part of the normal path, and this repository does not run it.
