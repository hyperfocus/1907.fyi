# Architecture

1907.fyi is a static site served by classic Firebase Hosting. The browser is the client. There is no custom application server. Firebase Authentication and Firestore provide member accounts and authorization for the administrative foundation. Public browsing does not require authentication.

## Stack

- Astro 7.3.8 renders pages at build time. Astro 7.4 and later require Node.js 22.22 or newer. This project stays on 7.3.8 so it builds on Node 22.12 and above, including the 22.16 environment used while it was created. Upgrade Astro and Node together.
- TypeScript, checked with `astro check`.
- Tailwind CSS 4, configured in `src/styles/global.css`.
- Content collections in `src/content.config.ts`, with Zod schemas in `src/lib/schemas.ts`.
- Pagefind indexes `dist/` after `astro build`. Search runs in the browser.
- A hand-written service worker in `public/sw.js` provides the installable app shell and offline fallback.
- Firebase JS SDK (client) for Google sign-in and Firestore profile reads/writes.
- Version-controlled `firestore.rules` and `firestore.indexes.json`, exercised by the Firebase Emulator Suite.
- Vitest covers rules that do not need a browser. `scripts/validate-links.mjs` checks the built HTML.
- GitHub Actions runs those checks. Classic Firebase Hosting is configured for project and site `fyi-7fa4a`. Deploys use Workload Identity Federation plus the Firebase CLI; setup stays documented in [DEPLOYMENT.md](DEPLOYMENT.md) until an owner runs `scripts/setup-firebase-hosting-wif.ps1`.

Typography uses Source Sans 3 only, self-hosted through Fontsource so the public site does not depend on a third-party font host. Do not introduce a second display face without an explicit design decision. The approved logos live in `public/brand/`: `logo-light.svg` for light backgrounds, `logo-dark.svg` for dark backgrounds, and `logo-navy.svg` for a navy plate. Matching PNG files sit beside them. The header and footer use `logo-dark.svg` because those bars stay navy in both themes. Do not redraw these files. They are not a Moose emblem.

`public/favicon.svg`, `public/favicon.ico`, the 16px and 48px favicons, and `public/apple-touch-icon.png` are the supplied icon files. `npm run icons` rebuilds only the files that are derived from those sources: `favicon-32x32.png` (taken from the 32px frame inside `favicon.ico`), the PWA PNGs in `public/icons/`, and `og.png` at 1200 by 630. The social image places `logo-dark.svg` on deep navy and adds the site description as **outlined** Source Sans 3 paths from `scripts/fonts/SourceSans3-Regular.otf`, so generation is deterministic across Linux CI and local machines. The manifest points at the 192px icon, the 512px icon, and the maskable 512px icon.

Color roles live in `src/styles/global.css` and `src/lib/brand.ts`. Text and interface pairs are checked against WCAG AA. Brand amber and river blue are not used as small text on the sand background, because those pairs do not pass.

## Two content planes

Keep educational and governance material separate from operational lodge data. Components must not mix the two sources of truth.

| Plane | Source of truth | Examples | Who changes it |
| --- | --- | --- | --- |
| Static educational and governance | Markdown in `src/content/`, schemas in `src/lib/schemas.ts`, built into `dist/` | Learning articles, meeting explainers, resource links, site-editorial pages | Editors through git pull requests |
| Dynamic operational | Firestore | User profiles and roles; calendar events and administrative audits (live); volunteer opportunities, registrations, and audits (live); short-lived announcements (later) | Organizers, editors, and administrators through `/admin` and member-facing forms |

Verified educational and governance Markdown stays source-controlled forever. Operational records that need live capacity, rosters, or frequent edits move to Firestore. Do not rewrite lasting governance text into the database.

## Authentication, roles, and `/admin`

- **Public access.** Educational pages and published calendar events remain readable while signed out.
- **Firebase Authentication.** Google sign-in with `browserLocalPersistence`. Sign-in unlocks `/admin` and write actions. It is not lodge membership verification and must not copy membership rolls. Client session startup in `src/lib/firebase/session.ts` uses a bootstrap epoch so `retryAuthInitialization()` invalidates in-flight startup work; a superseded attempt must not emit session state or register another `onAuthStateChanged` listener after a retry.
- **Profiles.** `users/{uid}` documents hold `uid`, `email`, `displayName`, `photoURL`, `role`, `createdAt`, and `updatedAt`. First sign-in creates `role: "member"` only.
- **Roles.** Map through `src/lib/access.ts`: registered user → `member`, organizer → `volunteer-organizer`, editor → `event-publisher`, administrator → `administrator`. UI asks permission helpers; Firestore rules enforce the same boundaries.
- **Bootstrap.** `scripts/bootstrap-admin.mjs` promotes an existing profile to administrator using Application Default Credentials or the Auth/Firestore emulators. There is no self-service elevation in the browser.
- **`/admin`.** Role-aware shell. Calendar event management is live for `event-publisher` and `administrator`. Volunteer opportunity management is live for `volunteer-organizer` and `administrator` (an event publisher does not inherit volunteer management). Announcements and in-portal user-role UI remain placeholders except bootstrap/admin role tools. Unauthenticated or under-privileged visitors see a denial state. Sitemap omits `/admin` and `/account`.
- **Client config.** Public web config uses `PUBLIC_FIREBASE_*` environment variables (see `.env.example`). Builds without those variables keep public pages working and show “sign-in not configured” states.

`firebaseConfigured()` returns true when the public Firebase web config is present. `calendarPersistenceAvailable()` and `volunteerPersistenceAvailable()` each follow that config so calendar and volunteer CRUD can ship independently. `persistenceAvailable()` stays false until announcement operational writes exist—Firebase Auth alone must not unlock those controls. Demonstration Markdown volunteer listings never write commitments.

## Reusable components and data interfaces

Pages and components should depend on plain TypeScript contracts, not on a storage technology.

| Module | Responsibility |
| --- | --- |
| `src/lib/calendar.ts` | `Schedulable`, `CalendarOccurrence`, month grouping, and occurrence expansion used by calendar and ICS views |
| `src/lib/events/*` | Firestore calendar event schema, America/New_York recurrence (including ordinal weekdays), validation, and audit shapes |
| `src/lib/coordination.ts` | Shared volunteer UI helpers (capacity labels, remaining seats) plus reserved shapes for hours, reminders, and member-submitted requests not yet implemented |
| `src/lib/volunteers/*` | Firestore opportunity/registration types, lifecycle transitions, and validation |
| `src/lib/access.ts` | Role permission matrix and helpers such as `canManageCalendarEvents()`, `canManageVolunteers()`, `canAccessAdminPortal()`, `calendarPersistenceAvailable()`, `volunteerPersistenceAvailable()`, `persistenceAvailable()` |
| `src/lib/firebase/*` | Public config, client init, session helpers, profile helpers, `calendar-events` and `volunteer-opportunities` adapters, and shared preview write-env guards |
| `src/lib/ui/*` | Reusable form validation feedback, async-action loading/dedupe, and accessible notifications |
| `src/lib/schemas.ts` / content collections | Front-matter validation for Markdown educational and demonstration operational files |

`src/lib/firebase/calendar-events.ts` and `src/lib/firebase/volunteer-opportunities.ts` map Firestore documents into calendar and board shapes so boards, cards, and ICS downloads reuse existing UI. Markdown-backed educational routes continue to use Astro content collections and never go through those adapters.

## Content and publication

Components do not contain lodge rules. Rules, lasting notices, and resource descriptions are Markdown files with typed front matter.

**Permanent election editorial policy.** The site does not publish candidate information, campaign materials, nominations, election schedules, open positions, or election results—on articles, calendars, announcements, notifications, or social previews. Neutral educational summaries of governing communication rules live in the Learning Center. The canonical statement is `electionEditorialPolicy` in `src/lib/site.ts`.

`isVisible()` in `src/lib/publish.ts` drops drafts when `import.meta.env.PROD` is true. Dynamic routes call that helper, so draft URLs are not generated, not listed, and not indexed by Pagefind. In development, drafts render with a banner so editors can read them.

Schemas reject a published entry that has no `verifiedDate`. They also reject a published external-authority article, official announcement, event, or resource that has no source URL. Tests repeat that check on disk so a schema bypass is still caught.

Dates are `YYYY-MM-DD` strings. They are formatted in local calendar arithmetic so a date does not slip backward by a day in United States time zones.

## Freshness and the service worker

Governance pages go stale if a cache is allowed to win. The service worker uses **network-first** for document navigations, with a four-second timeout and then a cached copy. If neither is available, it serves `/offline/`, a self-contained page that does not depend on hashed CSS.

Hashed files under `/_astro/` are cache-first. The Pagefind index and `sw.js` are network-first. Other static files use stale-while-revalidate.

**Authenticated shells are never cached.** Paths under `/account/` and `/admin/`, and any request with an `Authorization` header, use network-only handling. Credentials and private records must not enter the page cache.

`CACHE_VERSION` namespaces those caches. Activating a new worker deletes caches from older versions. The update banner appears when a new worker is installed and a previous one was already controlling the page. It asks the member to refresh. It does not reload the page by itself.

The install banner listens for `beforeinstallprompt` on Android-capable browsers and shows Safari Add-to-Home-Screen instructions on iOS. It is dismissible and stays hidden in standalone display mode.

The service worker is registered only in production builds, so `npm run dev` is not cached.

Firebase Hosting sends `Cache-Control: no-cache` for HTML and the service worker, `no-store` for `/account/**` and `/admin/**`, and a long immutable cache for `/_astro/**`.

## URLs and metadata

`trailingSlash` is `always`, matching Firebase’s `trailingSlash: true`. Article URLs follow the section: `/learn/…/`, `/meetings/…/`, `/get-involved/…/`, `/about/…/`, plus `/updates/…/`, `/calendar/…/`, `/volunteer/…/`, and `/resources/…/`. Account and admin routes are `/account/` and `/admin/…/`. There is no `/elections/` section; Hosting redirects former election paths to the Learning Center election-communication article.

Each page sets a title, description, canonical URL, Open Graph tags, and a WebSite or Article JSON-LD object. `@astrojs/sitemap` writes the sitemap from the built routes and omits `/offline/`, `/account/`, and `/admin/`. The 404 page is `noindex`. Admin pages are also `noindex`.

## Search

Pagefind is the production search engine. The dev server and a failed Pagefind load fall back to a title-and-description list embedded in the search page. That list is built from the same visibility rules as the rest of the site, so production HTML does not include draft titles. Pagefind indexes the static educational shell; operational Firestore records are not part of that index and would need an explicit search design if they should be findable later.

## Calendar and volunteers

The public calendar merges build-time Markdown demonstration listings with live Firestore calendar events and published volunteer opportunities when Firebase is configured. Categories remain official lodge business, social, volunteer, and committee. Event origin labels distinguish lodge-official, independent, and member-reported information. Markdown demonstration volunteer requests still join the board as labeled demonstrations and never write commitments.

Firestore calendar events use `America/New_York`, support unknown times without inventing them, and expand weekly, monthly, and ordinal-weekday recurrence with bounded series and per-occurrence exceptions. Drafts and archives are manager-only. Anonymous clients may read published and cancelled records only. Public documents never include personal account fields; audits live in `calendarEventAudits` and are append-only for managers.

`/admin/calendar/` supports create, edit, preview, publish, cancel, archive, CSV template/import/export, and bulk publish/cancel/archive. CSV import stays in the browser, validates through the same event schema, defaults new rows to unpublished unverified drafts, preserves publication status on updates, and never silently overwrites or auto-verifies. Format details: [calendar-csv.md](./calendar-csv.md). Shared UI helpers under `src/lib/ui/` cover operation locking, async button states, inline validation, and toasts.

### Volunteer opportunities (Firestore)

Live volunteer opportunities are the single authoritative operational record. They are managed at `/admin/volunteers/`, listed on `/volunteer/`, detailed at `/volunteer/opportunity/?id=…`, tracked per member at `/volunteer/mine/`, and summarized for organizers at `/volunteer/dashboard/`. Published opportunities also appear on the calendar and agenda as the volunteer category, linking to the opportunity detail URL—there is no duplicated calendar document for each opportunity.

Suggested collections (implemented):

| Path | Visibility | Purpose |
| --- | --- | --- |
| `volunteerOpportunities/{opportunityId}` | Public fields for `open` / `filled` / `cancelled` / `completed`; managers also read drafts and archives | Title, schedule, capacity, status, `registrationClosesAt`, `hasRegistrationHistory`, public contact label, source metadata |
| `volunteerOpportunities/{opportunityId}/registrations/{uid}` | Self or volunteer manager | One registration document per user; `confirmed` or `cancelled` |
| `volunteerOpportunityPrivate/{opportunityId}` | Volunteer managers only | Creator/updater UIDs, last audit pointer, organizer-only contact label |
| `volunteerAudits/{auditId}` | Volunteer managers only | Append-only create/update/register/cancel summaries (no emails or private phones) |

Lifecycle: `draft` → `open` → `filled` (capacity) → `cancelled` / `completed` → `archived`. Filled status tracks actual capacity (`confirmedCount == volunteersRequested`). Managers cannot reduce requested capacity below confirmed registrations. Destructive delete is refused; cancel or archive instead. `hasRegistrationHistory` is set atomically with the first registration and cannot be reset.

Registration and cancellation use Firestore transactions with deterministic IDs (`registrations/{uid}`). Each write pairs a registration document (`lastAuditId`), a capacity update (including `hasRegistrationHistory: true` on register), and a matching `volunteerAudits` entry validated with `getAfter` (including before/after status). `registrationClosesAt` is a UTC Timestamp computed from America/New_York wall time (known end time or end of last date) so client checks and rules share one DST-correct boundary. Creation/mutation/audit timestamps must equal `request.time`. Collection-group rules authorize registration reads only; writes stay on the nested opportunity path. Public lists use upcoming vs past windows on `registrationClosesAt` with cursor pagination; calendar/agenda, the volunteer board, admin, roster, audit, dashboard, and My Commitments walk pages under Spark-friendly page sizes with Load More (no silent multi-page fetch). Dashboard statistics cover loaded rows only and say so when more pages remain. Website authentication is not verified Moose membership.

Hours tracking, waitlists, recurring per-occurrence registration, email/SMS reminders, and member-submitted opportunity moderation remain deferred.

## Security rules posture

Authorization is enforced in `firestore.rules`:

- Unauthenticated clients cannot read or write profiles.
- A user may create only their own document with `role == "member"`.
- A user may update their own display fields but cannot change `role` or `email`.
- Only `administrator` may list users or change roles.
- `calendarEvents` are public fields only (no administrative UIDs). Anonymous clients may read published/cancelled records; create/update require `event-publisher` or `administrator`, schema validation, and a matching audit + private metadata in the same batch (`getAfter` / `existsAfter`).
- `calendarEventPrivate` holds UIDs and the latest audit pointer; manager-only.
- `calendarEventAudits` are manager-read and append-only create; never public.
- `volunteerOpportunities` follow the same public/private split. Anonymous clients may read public statuses; create/update require `volunteer-organizer` or `administrator` (not event publishers alone), schema validation, and paired private + audit writes.
- Registrations are self-writable only for the signed-in UID, with atomic capacity validation. Rosters are manager-only. Audits never store personal contact details.
- Hosting preview domains cannot mutate calendar or volunteer records in the client; emulator writes remain available for tests.
- Unknown collections deny all access until a later increment adds them deliberately.

Emulator tests in `tests/firestore.rules.test.ts` cover allowed and denied operations. Run `npm run test:rules` (requires Java for the Firestore emulator).

## What this design refuses

Rendering rules from memory would imply certainty the editors do not have. Copying a lodge membership roll or executive-session material into this project is out of bounds. Analytics and paid third-party trackers stay out. Permanent service-account key files stay out. Self-service privilege elevation stays out. See [ROADMAP.md](../ROADMAP.md).
