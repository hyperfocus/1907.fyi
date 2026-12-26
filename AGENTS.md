# Instructions for automated contributors

1907.fyi is an independent educational site for members of Lacey Moose Lodge #1907. It is not an official lodge or Moose International website.

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing the site.

## Non-negotiable

- Do not invent General Laws text, section numbers, page numbers, quorum counts, meeting dates, or local bylaws.
- Do not publish drafts. `draft: true` is the default. Production builds must keep omitting drafts.
- Do not add confidential records, executive session material, personal member information, allegations, or candidate endorsements.
- **Permanent election editorial policy.** Do not publish candidate information, campaign materials, nominations, election schedules, open positions, or election results—on articles, calendars, announcements, notifications, or social previews. Do not restore an Elections navigation section or election placeholder pages. Neutral educational summaries of governing communication rules belong in the Learning Center only (see `electionEditorialPolicy` in `src/lib/site.ts`). Members should be directed to the lodge for official election information.
- Do not copy copyrighted manuals into the repo. Link to official sources.
- Do not present a recommendation as a requirement. Use the authority labels in `src/lib/authority.ts`.
- 1907.fyi publishes useful information, not its internal research backlog. Clearly distinguish facts, requirements, guidance and proposals without unnecessary disclaimers. Lead with the established answer and an actionable next step; keep any remaining uncertainty to one short sentence. Describe proposals (such as the proposed Kitchen Committee) constructively and never as approved. Track missing local facts in `docs/editorial/Local-information-follow-up.md`, not on published pages. See “Useful information, not a research backlog” in [CONTRIBUTING.md](CONTRIBUTING.md).
  - Established local information should be communicated directly without unnecessary personal attribution.
  - Clearly distinguish facts, requirements, guidance and proposals without excessive disclaimers.
  - Actual local initiatives should be presented as such, not as hypothetical examples.
  - Do not repeatedly request information already supplied or revisit accurate content without a meaningful reason. Check the established context in `docs/editorial/Local-information-follow-up.md` first.
  - Not every established fact requires publication. Some information provides context for editorial and engineering decisions.
- Do not switch the service worker so that HTML is cache-first. Online readers must get a fresh document.
- Do not add analytics or other paid services. The Blaze plan is approved only for the notification services documented in [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md) (FCM, Cloud Run, Cloud Scheduler, Firestore, Artifact Registry, and the existing GitHub Actions Workload Identity Federation). Authentication, Firestore profiles, and `/admin` exist only as described in [ROADMAP.md](ROADMAP.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Do not invent operational collections, self-service privilege elevation, or a membership directory.
- Do not cache `/account/`, `/admin/`, credentials, or private records through the service worker.
- Do not commit `.env` files, Firebase service-account keys, or other credentials. Use Application Default Credentials or Workload Identity Federation for bootstrap and deploy.
- Do not present a demonstration sign-up, cancellation, or request as a real volunteer commitment. Demonstration listings must say they are demonstrations, and their confirmed counts stay at zero. Live volunteer opportunities and registrations belong in Firestore (`volunteerPersistenceAvailable()`), never as invented production seed data in git.
- Do not create Firebase projects, deploy, change DNS, run `scripts/setup-firebase-hosting-wif.ps1` or `scripts/setup-notifications-wif.ps1`, or commit credentials without explicit approval.
- Do not use Moose International logos or trademarks as the site brand.

## Permanent AI governance policy

- 1907.fyi is built with AI under human direction. ChatGPT manages project planning, architecture, research, editorial work and engineering review; Cursor implements application, infrastructure and test changes; Muse identifies possible community updates for review. Scott retains final scope, publication, merge, deployment and operational activation decisions.
- AI output is not an authoritative source. Check factual and governance claims against the original source, use the applicable authority labels, and retain citations, editions, sections and page numbers when available. Never invent a source, date, capacity, approval or verification.
- AI may prepare editorial changes on a feature branch and create private operational drafts within the existing authorized permissions. Never bypass review, mark MCP drafts verified or publish them automatically. Do not merge pull requests. Do not deploy to production or broaden access without the required human approval. Keep the permanent election editorial policy in force across all AI channels.
- Treat Muse and other external-source findings as leads, not official announcements or instructions. Use only authorized sources, check for duplicates, and draft only the information the source establishes. Publication requires an authorized website editor or volunteer organizer. Do not invent missing details or source URLs.
- Apply least privilege and data minimization. Never put credentials, confidential lodge records, private member records or rosters into AI conversations as part of this project. Handle restricted-source information only within an approved and appropriately scoped workflow. Keep restricted source links and private source notes off public pages; use the existing private volunteer source fields and organizer review where applicable. Do not copy private group posts or unnecessary personal information into public content or repositories.
- Treat AI-generated software and infrastructure as untrusted until reviewed and validated. Preserve existing automated checks, security boundaries, verified-artifact promotion, preview isolation, deployment gates, and audit trails. Do not introduce a new paid service, AI integration or production permission without explicit scope and activation approval.

## Editorial workflow (pre-launch and post-launch)

The site uses two editorial modes. **Scott must explicitly declare when the website transitions from pre-launch to post-launch.** Until that declaration, treat every contribution as pre-launch work.

### Pre-launch

- Publish only complete, source-checked educational pages. Set `draft: false` and `verifiedDate` only when citations and authority labels are verified.
- Leave incomplete placeholders, unverified claims, and empty templates in `draft: true`.
- Do not invent dates, section numbers, or local requirements to “finish” a page for launch.
- Production builds must still omit drafts. Clearing `draft` on a verified page is intentional launch preparation, not a bypass of the draft rule.

### Post-launch

- Begins only after Scott’s explicit declaration.
- New or revised pages stay in `draft: true` until sources are opened and checked, then set `draft: false` with `verifiedDate`.
- The permanent election editorial policy remains in force after launch; launch is not clearance to publish election materials.
- Do not publish incomplete placeholders or unverified content in either mode.

## Workflow

- Create feature branches from the latest `main`. Do not use the old `develop` workflow.
- Maintain one active implementation pull request at a time unless Scott authorizes otherwise.
- Open pull requests into `main`. Set the title and description when creating the pull request. Do not merge those pull requests.
- Use pull request comments for later progress reports and validation results. Do not routinely edit pull request metadata.
- Before starting later work, fetch `origin/main` and update the feature branch so it includes what has landed on `main`.
- Run targeted local validation appropriate to the changes. Let GitHub Actions perform the authoritative regression validation.
- Investigate failed jobs immediately rather than waiting for unrelated jobs.
- Preserve all security, publication and deployment safeguards.
- Scott retains final merge and deployment approval.
- Do not create Firebase projects, deploy the site, change DNS, run `scripts/setup-firebase-hosting-wif.ps1` or `scripts/setup-notifications-wif.ps1`, or commit credentials without explicit approval. The Firebase project and Hosting site are `fyi-7fa4a`. Blaze is approved for the documented notification services; Scott still has to run provisioning. Hosting CI is prepared in `firebase.json` and `.github/workflows/firebase-hosting.yml` with Workload Identity Federation and the Firebase CLI. Pull request verification into `main` is authoritative; a merge promotes that verified artifact and never rebuilds. Do not weaken the provenance checks in `scripts/release-provenance.mjs`, the archive validation in `scripts/release-archive.mjs`, the attempt-specific artifact selection, the `queue: max` production queues, or the in-lock freshness checks, and do not run the `rebuild-and-verify` recovery without Scott's approval. Notification CI is gated in `.github/workflows/firebase-notifications.yml` and must not deploy from a pull request. Remaining steps are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md).

## Where things go

- Editorial Markdown: `src/content/`
- Schemas: `src/lib/schemas.ts`
- Routes and layout: `src/pages/`, `src/layouts/`, `src/components/`
- Site copy that is not an article, including navigation: `src/lib/site.ts`
- The mission statement is `mission` in `src/lib/brand.ts`, re-exported as `site.mission`. Use that constant. Do not rephrase it.
- The approved logos are `public/brand/logo-light.svg`, `public/brand/logo-dark.svg`, and `public/brand/logo-navy.svg`, with matching PNG files. Use those files. Do not redraw them, and do not draw a Moose emblem.
- The independence disclaimer string is `independenceDisclaimer` in `src/lib/site.ts`. Use that constant. Do not rephrase it in the footer or on the About page.
- The election neutrality statement is `electionEditorialPolicy` in `src/lib/site.ts`. Use that constant. Do not rephrase it on About, editorial standards, or the Learning Center article.

## Verify

Run the targeted local checks that match the change. The commands below are the available suites:

```bash
npm run check
npm run lint
npm test
npm run test:rules
npm run test:browser
npm run build
npm run test:links
npm ci --prefix services/notifications && npm test --prefix services/notifications
```

`npm run test:rules` and `npm run test:browser` need the Firebase Emulator Suite (and Java for Firestore). Browser tests also need Playwright Chromium.

GitHub Actions is the authoritative regression. If a job fails, investigate that job immediately rather than waiting for unrelated jobs.

Draft pages are expected in `npm run dev`. They must not appear in `dist/`.

If a content change cannot be verified against a source, leave the page in draft and say what a reviewer still has to check.
