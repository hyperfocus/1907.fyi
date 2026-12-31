# Architecture

1907.fyi is a static site served by classic Firebase Hosting. The browser is the client for pages. Firebase Authentication and Firestore provide member accounts and authorization for the administrative foundation. Public browsing does not require authentication.

Notification delivery is a separate worker. Cloud Run in `us-central1` runs private `notifications` when Cloud Scheduler calls `POST /v1/tick`. A second Cloud Run service, `notifications-api`, uses the same image for Firebase-authenticated current-device test push behind Hosting. The worker reads Firestore (`nam5`) with the Admin SDK and may send Firebase Cloud Messaging. It does not render the site. Hosting preview does not deploy it. Blaze is active for that stack (FCM, Cloud Run, Cloud Scheduler, Firestore, Artifact Registry, and the existing GitHub Actions identity). Production currently keeps dry run on and `notifications-tick` paused. Details, cost, and the kill switch are in [NOTIFICATIONS.md](NOTIFICATIONS.md). Hosting stays on the classic path in [DEPLOYMENT.md](DEPLOYMENT.md).

## Stack

- Astro 7.3.8 renders pages at build time. Astro 7.4 and later require Node.js 22.22 or newer. This project stays on 7.3.8 so it builds on Node 22.12 and above, including the 22.16 environment used while it was created. Upgrade Astro and Node together.
- TypeScript, checked with `astro check`.
- Tailwind CSS 4, configured in `src/styles/global.css`.
- Content collections in `src/content.config.ts`, with Zod schemas in `src/lib/schemas.ts`.
- Pagefind indexes `dist/` after `astro build`. Search runs in the browser.
- A hand-written service worker in `public/sw.js` provides the installable app shell and offline fallback.
- Firebase JS SDK (client) for Google sign-in, Firestore profile reads/writes, optional web push, and leadership portrait uploads to Cloud Storage. Only the administrator screen loads the Storage module.
- `public/sw.js` is the only service worker (`CACHE_VERSION` v5). Firebase Cloud Messaging is initialized inside that worker from a `1907:FCM_CONFIG` message. Document navigations stay network-first.
- `services/notifications` is the Cloud Run processor for inbox rows and FCM. Browser clients cannot create `reminderWork`. Reviewers may receive draft-ready notices for calendar and volunteer drafts. Members may request a current-device test push after the processor is provisioned.
- Version-controlled `firestore.rules` and `firestore.indexes.json`, exercised by the Firebase Emulator Suite.
- Vitest covers rules that do not need a browser. `scripts/validate-links.mjs` checks the built HTML.
- GitHub Actions runs those checks once per change: `firebase-hosting.yml` verifies each pull request into main and builds the deploy artifact, `ci.yml` covers develop pushes without an open pull request and non-main pull requests, and a merge into main promotes the verified artifact after provenance checks instead of rebuilding. See the workflow execution matrix and verified artifact promotion in [DEPLOYMENT.md](DEPLOYMENT.md). Classic Firebase Hosting is configured for project and site `fyi-7fa4a`. Deploys use Workload Identity Federation plus the Firebase CLI; setup stays documented in [DEPLOYMENT.md](DEPLOYMENT.md) until an owner runs `scripts/setup-firebase-hosting-wif.ps1`.

Typography uses Source Sans 3 only, self-hosted through Fontsource so the public site does not depend on a third-party font host. Do not introduce a second display face without an explicit design decision. The approved logos live in `public/brand/`: `logo-light.svg` for light backgrounds, `logo-dark.svg` for dark backgrounds, and `logo-navy.svg` for a navy plate. Matching PNG files sit beside them. The header and footer use `logo-dark.svg` because those bars stay navy in both themes. Do not redraw these files. They are not a Moose emblem.

`public/favicon.svg`, `public/favicon.ico`, the 16px and 48px favicons, and `public/apple-touch-icon.png` are the supplied icon files. `npm run icons` rebuilds only the files that are derived from those sources: `favicon-32x32.png` (taken from the 32px frame inside `favicon.ico`), the PWA PNGs and the notification badge in `public/icons/`, and `og.png` at 1200 by 630. The social image places `logo-dark.svg` on deep navy and adds the site description as **outlined** Source Sans 3 paths from `scripts/fonts/SourceSans3-Regular.otf`, so generation is deterministic across Linux CI and local machines. The manifest points at the 192px icon, the 512px icon, and the maskable 512px icon.

Color roles live in `src/styles/global.css` and `src/lib/brand.ts`. Text and interface pairs are checked against WCAG AA. Brand amber and river blue are not used as small text on the sand background, because those pairs do not pass.

## Two content planes

Keep educational and governance material separate from operational lodge data. Components must not mix the two sources of truth.

| Plane | Source of truth | Examples | Who changes it |
| --- | --- | --- | --- |
| Static educational and governance | Markdown in `src/content/`, schemas in `src/lib/schemas.ts`, built into `dist/` | Learning articles, meeting explainers, resource links, site-editorial pages | Editors through git pull requests |
| Dynamic operational | Firestore | User profiles and roles; calendar events and administrative audits (live); volunteer opportunities, registrations, and audits (live); short-lived operational announcements and audits (live); private organizational groups, positions, assignments, vacancies, evidence locators, scoped grants and audits (Phase B4 foundation; B5a admin screens for groups and Trustee settings; off by default); leadership directory drafts, published entries and portraits (off by default) | Organizers, editors, and administrators through `/admin` and member-facing forms |

Verified educational and governance Markdown stays source-controlled forever. Operational records that need live capacity, rosters, or frequent edits move to Firestore. Do not rewrite lasting governance text into the database.

## Authentication, roles, and `/admin`

- **Public access.** Educational pages and published calendar events remain readable while signed out.
- **Firebase Authentication.** Google sign-in with `browserLocalPersistence` as the primary store from the moment Auth is created (`initializeAuth` in `src/lib/firebase/client.ts`), so the `setPersistence` call at each page load changes nothing. With the SDK default (IndexedDB first), that call moved the session between stores and briefly removed it, and leaving a page during that gap signed the member out. Sign-in unlocks `/admin` and write actions. It is not lodge membership verification and must not copy membership rolls. Client session startup in `src/lib/firebase/session.ts` uses a bootstrap epoch so `retryAuthInitialization()` invalidates in-flight startup work; a superseded attempt must not emit session state or register another `onAuthStateChanged` listener after a retry.
- **Profiles.** `users/{uid}` documents hold `uid`, `email`, `displayName`, `photoURL`, `role`, `createdAt`, and `updatedAt`. First sign-in creates `role: "member"` only.
- **Roles.** Map through `src/lib/access.ts`: registered user → `member`, organizer → `volunteer-organizer`, editor → `event-publisher`, administrator → `administrator`. UI asks permission helpers; Firestore rules enforce the same boundaries.
- **Bootstrap.** `scripts/bootstrap-admin.mjs` promotes an existing profile to administrator using Application Default Credentials or the Auth/Firestore emulators. There is no self-service elevation in the browser. Browser clients cannot grant or remove `administrator`.
- **`/admin`.** Role-aware shell. Calendar event management is live for `event-publisher` and `administrator`. Volunteer opportunity management is live for `volunteer-organizer` and `administrator` (an event publisher does not inherit volunteer management). Announcement management is live for `administrator` only. Website account review and non-administrator role assignment are live for `administrator` at `/admin/users/`. The leadership directory editor (`/admin/leadership/`) is for `administrator` only. Organization group configuration, Trustee settings and committee interest review (`/admin/organization/interest/`) are at `/admin/organization/` for `administrator`, with a narrow path exception for accounts that hold an active organization grant (organization paths only; no role promotion). Since milestone 1B, a website coordinator (an active `review-interest` grant) may open only the organization overview and the interest queue for their own groups. Organization mutations also require `PUBLIC_ORGANIZATION_OPERATIONS` and `organizationSettings/control.enabled`. Unauthenticated or under-privileged visitors see a denial state. Sitemap omits `/admin` and `/account`.
- **Website role assignment.** Administrators may change another non-administrator account among `member`, `volunteer-organizer`, and `event-publisher` with a required reason. Self-changes and administrator targets are refused. Each change runs in a Firestore transaction that re-reads `updatedAt`, updates only `role` / `updatedAt` / `lastRoleAuditId`, and writes `userRoleAudits/{auditId}` atomically. Profile listeners refresh navigation and revoke unauthorized admin surfaces without another sign-in.
- **My 1907 (`/account/`).** Signed-in members get a personal dashboard: greeting, commitments (from registration pages ordered by `updatedAt`, then filtered/sorted by schedule with an explicit partial-result note), upcoming calendar occurrences, pinned announcements, role-aware quick links, and private bookmarks in `users/{uid}/savedItems/{itemId}`. Bookmarks store type, source id, optional occurrence date, and `savedAt` only. Owner-only rules; administrators do not inherit another user’s bookmarks. An optional private skills profile lives at `users/{uid}/volunteerSkills/` (see [Volunteer skills registry](#volunteer-skills-registry-milestone-3a)). Notification preferences live at `users/{uid}/notificationPreferences/settings`, this browser’s push device at `users/{uid}/notificationDevices/{id}`, and the inbox at `users/{uid}/notifications`. Owners may read the inbox and mark items read or dismissed. Inbox creates are server-only. Signed-out visitors still see the Google sign-in explanation without a forced redirect.
- **Client config.** Public web config uses `PUBLIC_FIREBASE_*` environment variables (see `.env.example`). Builds without those variables keep public pages working and show “sign-in not configured” states.

`firebaseConfigured()` returns true when the public Firebase web config is present. `calendarPersistenceAvailable()`, `volunteerPersistenceAvailable()`, and `announcementPersistenceAvailable()` each follow that config so calendar, volunteer, and announcement CRUD can ship independently. `organizationPersistenceAvailable()` also requires `PUBLIC_ORGANIZATION_OPERATIONS=true`, so organization records stay off unless a build opts in. `persistenceAvailable()` is an alias for `announcementPersistenceAvailable()`. Role checks still gate every write; Firebase Auth alone does not unlock management controls. Demonstration Markdown volunteer listings never write commitments.

## Reusable components and data interfaces

Pages and components should depend on plain TypeScript contracts, not on a storage technology.

| Module | Responsibility |
| --- | --- |
| `src/lib/calendar.ts` | `Schedulable`, `CalendarOccurrence`, month grouping, and occurrence expansion used by calendar and ICS views |
| `src/lib/events/*` | Firestore calendar event schema, America/New_York recurrence (including ordinal weekdays), validation, and audit shapes |
| `src/lib/coordination.ts` | Shared volunteer UI helpers (capacity labels, remaining seats) plus reserved shapes for hours, reminders, and member-submitted requests not yet implemented |
| `src/lib/volunteers/*` | Firestore opportunity/registration types, lifecycle transitions, and validation |
| `src/lib/announcements/*` | Firestore announcement types, validation, time-window visibility, paging, and the safe Markdown subset renderer |
| `src/lib/access.ts` | Role permission matrix and helpers such as `canManageCalendarEvents()`, `canManageVolunteers()`, `canManageAnnouncements()`, `canManageUserRoles()`, `canAccessAdminPortal()`, `permissionChangeSummary()`, `calendarPersistenceAvailable()`, `volunteerPersistenceAvailable()`, `announcementPersistenceAvailable()`, `persistenceAvailable()` |
| `src/lib/firebase/*` | Public config, client init, session helpers, profile helpers, `calendar-events`, `volunteer-opportunities`, `announcements`, and `users` adapters, the shared `resolveAfterCommit` helper, and preview write-env guards |
| `src/lib/ui/*` | Reusable form validation feedback, async-action loading/dedupe, and accessible notifications |
| `src/lib/schemas.ts` / content collections | Front-matter validation for Markdown educational and demonstration operational files |
| `src/lib/organization/*` | Educational organization model: standing committees, offices, relationships, verified citations, and the chart graph. See [ORGANIZATION.md](ORGANIZATION.md) |
| `src/lib/toolkit/*` | Committee template library (`templates.ts`), the build-time RTF and plain-text renderers (`render.ts`), and template heading ids. Static only; no storage. See [ORGANIZATION.md](ORGANIZATION.md#committee-startup-and-operating-toolkit) |
| `src/lib/diagrams/*`, `src/components/diagrams/*`, `src/generated/diagrams/*` | Typed educational diagram registry, Mermaid source definitions, and committed static SVG flowcharts. `npm run diagrams` regenerates the SVGs with the pinned development-only Mermaid package and Playwright; pages inline the safe self-hosted graphics and keep a compact HTML explanation. No browser-side Mermaid runtime or CDN. Article pages bind diagrams through `ArticlePage`; the organization chart, governance overview and volunteer board place theirs explicitly. |
| `src/lib/organization/operations/*` | Phase B4/B5a operational contracts: collection names, record types, ids, lifecycle transitions, validation mirrored by the rules, scoped grant evaluation, admin-path helpers, and directory merge for standing overlays |
| `src/lib/firebase/organization-interest.ts`, `src/lib/organization/operations/interest.ts` | Milestones 1A and 1B expressions of interest: idempotent submit, withdraw and sharing transactions, own, administrator and coordinator list reads, and the pure eligibility, date, disclosure and public display rules the Firestore rules mirror |
| `src/lib/firebase/organization.ts` | Transactional adapter for organization records: stale-version checks, paired audits, review stamps, seat locks, position and Trustee counters, bounded group list/detail reads, reserved evidence ids, and caller-reserved write audit ids |
| `src/lib/firebase/organization-save.ts`, `src/scripts/admin-organization-form-lifecycle.ts`, `src/lib/organization/operations/operation-identity.ts` | B5a tracked save orchestration, immutable save-operation identity, and the shared form lifecycle (ticket ownership, live draft ownership, save states, operation registry, retryable journals with bounded non-evicting admission, exact evidence recovery, local create recovery) used by both the group and Trustee forms. See [ORGANIZATION.md](ORGANIZATION.md#b5a-save-lifecycle) |

`src/lib/firebase/calendar-events.ts` and `src/lib/firebase/volunteer-opportunities.ts` map Firestore documents into calendar and board shapes so boards, cards, and ICS downloads reuse existing UI. Markdown-backed educational routes continue to use Astro content collections and never go through those adapters.

## Content and publication

Components do not contain lodge rules. Rules, lasting notices, and resource descriptions are Markdown files with typed front matter.

**Permanent election editorial policy.** The site does not publish candidate information, campaign materials, nominations, election schedules, open positions, or election results—on articles, calendars, announcements, notifications, or social previews. Neutral educational summaries of governing communication rules live in the Learning Center. The canonical statement is `electionEditorialPolicy` in `src/lib/site.ts`.

`isVisible()` in `src/lib/publish.ts` drops drafts when `import.meta.env.PROD` is true. Dynamic routes call that helper, so draft URLs are not generated, not listed, and not indexed by Pagefind. In development, drafts render with a banner so editors can read them.

Schemas reject a published entry that has no `verifiedDate`. They also reject a published external-authority article, official announcement, event, or resource that has no source URL. Tests repeat that check on disk so a schema bypass is still caught.

Committee profiles (`src/content/committees/`) and the organization roles and relationships (`src/content/organization/*.yaml`) are educational collections too. Each statement is labeled as a General Laws requirement, handbook guidance, or an editorial suggestion, and its citations are validated against a verified page map. They hold no names, assignments, or local groups. [ORGANIZATION.md](ORGANIZATION.md) records the decision, the source review, and the seams reserved for later operational data.

The committee templates are recommended practice, not Moose International forms. Each is defined once in `src/lib/toolkit/templates.ts` and built into a printable page plus static `.rtf` and `.txt` downloads under `/learn/committee-templates/files/`. Downloads are ordinary static files, so they need no account, no service, and no service-worker change. Nothing about a template is stored per member.

Dates are `YYYY-MM-DD` strings. They are formatted in local calendar arithmetic so a date does not slip backward by a day in United States time zones.

## Freshness and the service worker

Governance pages go stale if a cache is allowed to win. The service worker uses **network-first** for document navigations, with a four-second timeout and then a cached copy. If neither is available, it serves `/offline/`, a self-contained page that does not depend on hashed CSS.

Hashed files under `/_astro/` are cache-first. The Pagefind index and `sw.js` are network-first. Other static files use stale-while-revalidate.

**Authenticated shells are never cached.** Paths under `/account/` and `/admin/`, and any request with an `Authorization` header, use network-only handling. Credentials and private records must not enter the page cache.

`CACHE_VERSION` namespaces those caches. The current value is `v5`. `v4` added Firebase Cloud Messaging on this same worker; `v5` clears pages cached from the demonstration calendar and volunteer listings, which production no longer publishes. Activating a new worker deletes caches from older versions. The update banner appears when a new worker is installed and a previous one was already controlling the page. It asks the member to refresh. It does not reload the page by itself.

Firebase compat scripts load during worker evaluation. Config comes from `/firebase-sw-config.json` on activate and from `1907:FCM_CONFIG` when a tab is open. The `push` listener always displays the payload (deduped if Messaging's background handler also runs), so a cold-started worker does not drop the first event while Messaging initializes. Click targets stay same-origin relative paths, or `/account/notifications/` when the payload has none. Foreground messages are handled site-wide. Do not register a second service worker for push. HTML stays network-first.

The automatic install banner appears only on the homepage, and only on Android after the browser fires `beforeinstallprompt`. It is never shown on iPhone, iPad, desktop, unsupported browsers, or an already installed app. It is dismissible for 30 days and stays hidden in standalone display mode. Manual instructions, including Safari’s Add to Home Screen, stay on `/install/`, which remains in site navigation.

The service worker is registered only in production builds, so `npm run dev` is not cached.

Firebase Hosting sends `Cache-Control: no-cache` for HTML and the service worker, `no-store` for `/account/**` and `/admin/**`, and a long immutable cache for `/_astro/**`.

## URLs and metadata

`trailingSlash` is `always`, matching Firebase’s `trailingSlash: true`. Article URLs follow the section: `/learn/…/`, `/meetings/…/`, `/get-involved/…/`, `/about/…/`, plus `/updates/…/`, `/calendar/…/`, `/volunteer/…/`, and `/resources/…/`. Account and admin routes are `/account/` and `/admin/…/`. There is no `/elections/` section; Hosting redirects former election paths to the Learning Center election-communication article.

Each page sets a title, description, canonical URL, Open Graph tags, and a WebSite or Article JSON-LD object. `@astrojs/sitemap` writes the sitemap from the built routes and omits `/offline/`, `/account/`, and `/admin/`. The 404 page is `noindex`. Admin pages are also `noindex`.

## Search

Pagefind is the production search engine. The dev server and a failed Pagefind load fall back to a title-and-description list embedded in the search page. That list is built from the same visibility rules as the rest of the site, so production HTML does not include draft titles. Pagefind indexes the static educational shell; operational Firestore records are not part of that index and would need an explicit search design if they should be findable later.

## Calendar and volunteers

The public calendar merges published Markdown events with live Firestore calendar events and published volunteer opportunities when Firebase is configured. Categories are official lodge business, social, volunteer, committee, and other (for events that fit none of the others). Event origin labels distinguish lodge-official, independent, and member-reported information. Demonstration events and volunteer requests are not application content. They exist only as test fixtures in `tests/fixtures/content/` (the schema still requires `draft: true` for them), so no build publishes their pages, search entries, sitemap entries or feeds, and `firebase.json` redirects their retired URLs to `/calendar/` and `/volunteer/`. The month view labels U.S. federal holidays (`src/lib/events/holidays.ts`) on their dates, with the observed Friday or Monday for a weekend holiday, following 5 U.S.C. 6103 and the observed-date rules OPM publishes. They are computed for whatever year is shown, so nothing is stored in Firestore and nobody enters or approves them. They are labels, not events: they are not links, categories, ICS entries, feed items or notifications, and the calendar says they say nothing about lodge hours or closures. The calendar page also shows the established regular membership meeting schedule (`src/lib/local-meetings.ts`) as information, separate from posted occurrences. `/calendar/lodge.ics` contains only published Markdown events; members add live events from each event page's **Download ICS** and their commitments from My 1907.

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

#### Roles, sponsors and details (milestone 2A)

Opportunities carry optional fields, all absent on older records:

- `groupId`: a standing committee id, or a `local-*` group id with a current `organizationPublicGroups` display when it is chosen or changed. An unchanged sponsor whose profile later lapses is kept, but public pages then stop showing it. The opportunity links to the sponsor's public profile, and the committee or group page lists the sponsor's published, upcoming opportunities (query on `groupId`, `status`, `registrationClosesAt`; composite index in `firestore.indexes.json`).
- `serviceScope`: `lodge` or `community`.
- `details`: tasks, physical requirements and accessibility, age restrictions, supplies, dress and instructions. Never personal contact details.
- `roles`: up to six roles keyed by a stable id (a slug of the first name), each with a name, optional description, capacity and display order. Capacities sum to `volunteersRequested`.
- `roleConfirmed`: confirmed volunteers per role id, listing only roles with at least one. Only member sign-up and cancellation change it, so an organizer save never rewrites a commitment.

Registrations carry `roleId`. A record without `roles` has one implicit general role (`general`, “General volunteer”); a registration without `roleId` counts against it. The first organizer save converts such a record, counting its existing volunteers in the general role. Renaming or resizing a role keeps its id and its volunteers; a role with volunteers cannot be removed or set below them, and a role change by another organizer since the editor loaded is refused. A sign-up always sends the role id the member reviewed, including for a single role; if that role has since been removed, the sign-up is refused instead of counted against another role.

The opportunity page, My commitments, My 1907 and committee sign-ups share one account-scoped operation lifecycle (`createAccountScope` in `src/lib/ui/account-scope.ts`). Signing out, switching accounts or losing a usable profile starts a new scope: private state is cleared at once, and reads, sign-ups and cancellations started under the old scope can no longer render, notify or hold the new scope's lock. A registration read that fails shows that the registration could not be checked, never that the member is not signed up.

Members see role names (`hasNamedRoles`) when an opportunity has several roles or a single role with any name other than “General volunteer”. The details page, the sign-up confirmation, My commitments, My 1907 and the organizer rosters all use that one test. A single general role keeps the plain sign-up without role labels.

Role ids are lowercase words joined by hyphens, at most 40 characters (`isVolunteerRoleId`), so a stored id can never be an object key such as `__proto__`. `opportunityRoles` skips entries with an invalid id or malformed fields, and reads confirmed counts only from the record's own keys.

Rules enforce per-role capacity in the same transaction as the overall count: a sign-up moves exactly one role's count by one, within that role's capacity, and a cancellation releases the role the registration names. Organizer-save checks for roles, sponsor, scope and details run in the paired `volunteerOpportunityPrivate` rule (via `get`/`getAfter` of the opportunity) because the opportunity rule is close to Firestore's 1,000-expression limit; every manager save writes the private document, so the checks always run.

Those checks mirror the client schema:

- Role ids follow the pattern above.
- Each role has exactly a name (1 to 80 characters), a description (null, or up to 500 characters), a whole-number capacity of at least 1 that holds its confirmed volunteers, and a whole-number order from 0 to n−1.
- Capacities add up to `volunteersRequested`.
- Details use only the six known keys, each text of up to 1,000 characters.

Rules do not check that orders are unique, because the expression budget does not allow it. The client always writes 0 to n−1, and `opportunityRoles` breaks ties by role id.

Details, and roles with an unchanged total, that a save leaves as they were are not checked again. The matching audit's details (author, time, opportunity) are enforced once, by the audit's own rule. The six-role cap keeps the largest case (six roles and all details at their limits, with a local sponsor) within that limit, and rules tests exercise it. Staffing summaries (needed, confirmed and remaining by role) appear in the admin editor and the organizer dashboard; rosters show role names to managers only. Public pages show counts, never names. A sign-up is a commitment, not proof of attendance or hours.

#### Recurring shifts (milestone 2B)

A repeating schedule is a set of ordinary opportunities, one per date, that share a public `seriesId`. There is no series document, scheduling engine, second registration system or migration. This is the simplest design that gives every date its own identity: each date already needs its own capacity, roles, role counts, status, closing time, cancellation notice, registrations (`registrations/{uid}`), private record and audit, and the existing documents, rules, transactions, notifications and calendar mapping already work per opportunity.

**Planning.** `planVolunteerSeries` in `src/lib/volunteers/series.ts` reuses the calendar's `expandRecurrence` (weekly, monthly on the same date, monthly on an ordinal weekday). It requires a last date, never allows unlimited repeats, and refuses the following:

- a first date in the past;
- a last date on or before the first date;
- a span of more than two years;
- an ordinal that does not describe the first date;
- duplicate dates, or excluded dates that are not in the schedule;
- a schedule with every date excluded;
- more than `MAX_SERIES_OCCURRENCES` (24, the calendar's limit).

A schedule over the limit is refused with the limit explained, never shortened. Month ends clamp, as in the calendar (January 31 is followed by February 28, or 29 in a leap year). Times are wall-clock Eastern time on each date, so each date's closing time (`registrationClosesAtDate`) moves with daylight saving time instead of drifting.

**Identity.** `seriesId` matches `s` followed by 12 lowercase letters or digits. A date's document id is `${seriesId}-${startDate}`, and a date in a schedule is a single day (`endDate` is null). Rules bind the id to the series and date on create. They also keep `seriesId` and the date unchanged on every later write, and keep the times unchanged once `confirmedCount` is above zero. A member's sign-up or cancellation cannot change `seriesId`. A series id is not a credential: reads and writes are authorized exactly as for any opportunity, and the public query on a series (`seriesId`, `status`, `startDate`) returns only published dates. Two composite indexes support the series queries.

**The approved schedule.** The create audit of each date (`volunteerAudits/{opportunityId}`, already append-only and manager-only) records what the organizer approved: `seriesDates`, every approved date, and `seriesTemplate`, the details each date is created from (title, description, times, location, roles with their ids and capacities, sponsor, lodge or community service, skills and details, contact settings, and source fields). Rules allow both only on a create audit: `seriesDates` as a list of at most 24, and `seriesTemplate` only alongside it, as a map. The approval lives on the audit rather than the private record because the private rule is within a few expressions of Firestore's 1,000-expression limit for the largest opportunity. The organizer-only contact label never reaches the public date; it is kept only on the manager-only audit and private record. `getVolunteerSeriesState` reads every saved date's create audit and requires them all to hold the same approval. If any is missing, unreadable or different, the schedule is marked for review (`problem`), and nothing more is saved or published for it automatically.

**Saving and recovery.** `saveVolunteerSeries` in `src/lib/firebase/volunteer-opportunities.ts` writes the dates one at a time, each with the existing opportunity, private-record and audit batch, as a draft. One batch per date keeps every request within the rules' per-request limits.

- **Repeats are harmless.** The id is deterministic and the rules refuse to create an existing document. A double submit, a retry or a second organizer saving the same schedule therefore cannot duplicate a date.
- **Missing dates come from the approval, never from a saved date.** Editing one saved date (its location, roles or capacity) before finishing changes only that date.
- **A retry is compared with the approval.** Called with the schedule now in the form, the save refuses to continue a partly saved schedule whose dates, skipped dates, times, location, roles, capacity, sponsor or other details differ (`VolunteerSeriesMismatchError`, naming what changed). Called without one (Finish saving), it finishes the stored approval.
- **Every failed write is reconciled from the create audit.** A date counts as saved only when its create audit (same id, same batch) holds the same approval; a document carrying the series id alone proves nothing. A different approval stops the save for review (`VolunteerSeriesReviewError`). A missing or unreadable outcome stops it with `VolunteerSeriesIncompleteError`, which says how many dates are saved and that nothing was published.
- **Publishing comes last**, only once every approved date exists, one date at a time. Each date is published in a transaction that writes only if the date is still a draft of this schedule when the write commits. A date found open or filled counts as already published. A cancelled, completed or archived date is left as it is and never reopened, and another organizer's changes are never overwritten. Each attempt's audit id is chosen in advance, so after an ambiguous response the run checks for that audit: if it exists, this run published the date; if not, the date's current status decides. A failed or unconfirmable date stops the run with the number of dates actually published. Running Publish draft dates again is safe: dates already handled get no new writes or audits. Until every date is published, the board shows only published dates and the editor shows the rest as drafts.
- **Losing permission** stops the save or the publication, because every write is a manager write.

**The editor.** Every confirmation describes the operation it will run:

- A first save lists the dates, times, roles and skipped dates.
- Retrying the same schedule says how many dates are already saved and how many remain.
- Retrying with a changed form says what changed and that the form will be saved as a separate, new schedule. The earlier drafts stay unpublished.
- Finish saving lists the missing dates and the approved details they will be created from, and says that edits to individual dates are not copied.
- Publish draft dates says that published, cancelled, completed and archived dates are left as they are.

Final messages report what was stored: dates saved, dates published, dates already published, and dates left as they are with their status.

The editor keeps the interrupted schedule's id and the account that started it in session storage (no schedule details), so after a reload it reopens that schedule's panel. Recovery state belongs to one account. Signing out, switching accounts or losing volunteer management clears it, hides the panel, and blocks schedule actions until the page is reloaded for the current account.

**Managing one date.** Each date is edited, cancelled, completed or archived on its own with the existing controls and checks (stale-editor refusal, role and capacity floors, cancellation notice). Its date never moves, and its times are locked once anyone signs up; to change either, cancel the date and post another. A cancelled date keeps its registrations and history, refuses new sign-ups, and leaves every other date alone. Volunteers are never moved to another date. Operations across a whole schedule are limited to Finish saving and Publish draft dates.

**Member surfaces.**

- The board groups dates of one schedule into one card: a summary, then every listed date with its own link, times, status and places by role. A full or cancelled date never hides the others.
- The opportunity page lists the other published dates. The sign-up confirmation names the title, the date with its weekday, the times, location, role and instructions, and says that it covers this date only.
- My commitments and My 1907 list each date as a separate commitment, soonest first, with the weekday. Cancelling names the date, time and role.
- The calendar maps each published date once, as before (`repeats: 'none'`), so nothing is expanded twice and no calendar event records are created for shifts.
- The committee page groups a sponsor's upcoming dates, and says when more are listed on the board.
- The organizer dashboard shows a summary row per schedule, then each date's staffing by role (“Cook 2 / 2”), with full, understaffed, empty and cancelled marked, and the private roster per date.

**Notifications.** Reminders and cancellation notices already run per registration and per opportunity, so each date gets its own reminder and no reminder is sent twice. There are no new categories or channels. Members receive one reminder per date they signed up for.

**Limits.**

- A saved schedule cannot be extended, shortened or edited as a whole. Edit dates one at a time, or post a new schedule.
- Rules do not check that a plan's dates follow a pattern. They check its size and that each date's id matches its own date, and the client planner does the rest.
- Separately, and already true before 2B, one organizer save that rewrites six maximum-length roles and all six details at their limits while also changing the sponsor exceeds the expression limit. Rules tests save those as two changes.

Hours tracking, waitlists, email and SMS reminders, and member-submitted opportunity moderation remain deferred. Web inbox reminders and optional browser push are the Cloud Run worker below.

### Volunteer skills registry (milestone 3A)

An optional, member-managed profile of skills a member would be willing to share. The page is `/account/skills/` (so the service worker never caches it), reached from My 1907 Quick access, Get Involved and the volunteer board under the label in `shareSkillsLabel`. Nothing else depends on it: browsing, signing up and committee interest work the same without a profile.

**Taxonomy.** `src/lib/volunteers/skills.ts` holds the categories and skills (stable lowercase ids), experience levels, preference and availability choices, contact channels, limits, the privacy points shown before consent, the consent label and version, and `validateVolunteerSkills`. Rules check only the id format, so a new skill or category is a change to that file alone. A retired id is dropped from a profile on its next save. There is no admin editor.

**Data.** Two owner-only documents, always written together in one transaction with the same `revision`:

| Path | Fields |
| --- | --- |
| `users/{uid}/volunteerSkills/profile` | `uid`, `profileId`, `schemaVersion` (1), `status` (`active` or `paused`), `skills` (map of skill id to level), `otherSkills`, `experience`, `qualifications`, `activities` (category ids), `serviceScope`, `commitments`, `availability`, `availabilityNote`, `consentVersion`, `consentedAt`, `createdAt`, `updatedAt`, `revision`, `lastSaveId` |
| `users/{uid}/volunteerSkills/contact` | `uid`, `profileId`, `schemaVersion`, `website`, `email`, `phone` (booleans), `phoneNumber` (only when `phone`), `preferredChannel` (one of the allowed channels, or null), `revision`, `updatedAt` |

The contact choices are a separate document so a future, narrower permission can cover them apart from the skills. Email contact means the sign-in address on `users/{uid}`; it is never copied. Free text is bounded (other skills 300, experience 1,000, qualifications 500, availability note 200 characters). The form and the privacy notice ask members not to enter license, certificate or identification numbers. As a limited safeguard, the client and the rules refuse six or more digits in a row; that cannot recognize every such number (letters, spaces or dashes defeat it), so it is not a guarantee, and it is kept narrow so grouped numbers such as “100,000” or “2019-2023” in an honest description still save. Withdrawn is not a stored state: withdrawal deletes both documents, leaving no tombstone or audit, and the member is shown as Not participating.

**Consent.** A new profile, and any profile whose consent is for an older notice, needs the unchecked agreement box. `consentVersion` must equal the current version in the rules and `consentedAt` must be the write's server time, or unchanged from the stored value. A paused profile may keep consent to an older notice, but cannot become active again without fresh consent, so changing what is collected or who may see it (as 3B will) only needs a new version.

**Profile identity.** Revisions start again at 1 when a member withdraws and creates a new profile, so a revision alone cannot tell two profiles apart. Each profile therefore has a `profileId` (`p` and 15 random lowercase letters or digits), chosen by the browser when the profile is created and kept by every retry of that creation. Rules require it on both documents, require both documents to carry the same `profileId` and `revision` after every write, and refuse any update that changes it. Rules cannot remember a deleted profile, so a fresh id on re-creation relies on the random id; what the rules guarantee is that no write continues one profile on top of another.

**Writes.** `src/lib/firebase/volunteer-skills-store.ts` takes a Firestore instance (rules tests run the same code); `volunteer-skills.ts` binds it to the site's database and refuses writes on preview domains. Every save, pause and resume names the `profileId` and revision the page loaded (revision 0 and a new id to create), plus an attempt id stored as `lastSaveId`:

- Inside the transaction, a different stored profile, a withdrawn profile, a profile that appeared while the page showed none, or a different revision is a conflict (`changed`, `removed` or `replaced`). Nothing is written, and the member's entries stay in the form. **Load the saved version** replaces them only when asked; after a withdrawal elsewhere, **Keep my entries as a new profile** keeps them for a new profile with fresh consent.
- A failed or lost response is checked against the server. The attempt counts as saved only if the stored profile has the same `profileId` and its `lastSaveId` is this attempt's; then it is reported once. If the check cannot be read, the page says the outcome is unconfirmed and keeps the entries. A retry of the same change to the same profile and revision reuses the attempt id (and a creation's new `profileId`), so it is never applied twice; a changed entry gets a new attempt. The store also refuses an attempt id reused for a different account, profile or change.
- Pause and resume rewrite only `status` (and the revision) through the same checks.
- Withdrawal names the `profileId` too. The transaction deletes both documents only if the stored profile has that id. A missing profile counts as already withdrawn, so repeats are harmless. A different profile (created again in another window, possibly after a withdrawal whose response was lost) is never deleted; the page says so and shows it. A lost response is checked the same way.
- A read uses the server, and a failed read shows **Try again** with the form hidden. It is never treated as “no profile”.

The page script uses `createAccountScope`, `FormController` and the scope's button actions. Sign-out, an account switch or a lost profile starts a new epoch: the form and contact details are cleared at once and any earlier read or save is ignored when it finishes. Emulator-only fault hooks on `window.__1907TestAuth` (`armVolunteerSkillsFaultForTests`, with a pause and release) drive the browser tests.

**My 1907.** One line under Quick access shows Not participating, Active or Paused with Create a profile or Manage, read with the same owner access. A failed read says so instead of guessing.

**Not in 3A.** No organizer, coordinator or administrator access, list, collection-group query, directory, search index, export, matching, invitations, outbound email or SMS, new notification categories, verification, background checks, attendance or hours. Sign-ups and committee requests are unchanged by pausing or withdrawing.

**3B.** Milestone 3B added an optional `sharing` map to the profile and a derived searchable copy; the owner-only documents stay owner-only. See [Skills search and invitations](#skills-search-and-invitations-milestone-3b).

### Skills search and invitations (milestone 3B)

Website administrators and people with current `find-volunteers` access for one group can search opted-in members in the Volunteer Skills Registry (`/account/skills-registry/`) before scheduling an activity. Invitations remain tied to an eligible open sponsored opportunity. An invitation never registers anyone or holds a place. No new service, scheduled job, notification channel or paid product is involved; everything is Firestore and rules.

**Consent.** The profile gains an optional `sharing` map (`version`, `consentedAt`, `lodge`, `community`) under its own notice, `DISCOVERY_CONSENT_VERSION` in `src/lib/volunteers/skills.ts` (`discoveryPrivacyPoints`, `discoveryConsentLabel`). The 3A `consentVersion` is unchanged, and profiles without `sharing` are not searchable; nothing was migrated. Turning sharing on, adding lodge or community, or keeping an agreement to an older notice needs the separate unchecked box and a fresh `consentedAt`; narrowing or turning it off does not. Sharing also requires website contact (`contact.website`), because invitations exist only on the website. Committee-by-committee sharing was considered and left out to keep the form short: the scope is lodge, community or both, and each coordinator search is limited to their authorized group. The December 24, 2026 discovery notice requires renewed consent for the broader registry audience, including administrators.

**Searchable copy.** `volunteerDiscovery/{uid}` holds exactly `uid`, `profileId`, `revision`, `consentVersion`, `displayName` (from `users/{uid}`), `skills`, `skillIds`, `activities`, `commitments`, `availability`, `shareLodge`, `shareCommunity` and `updatedAt`. It never holds contact choices, email, phone, free text, qualifications or the 3A consent. Rules (`discoveryFollows`) require every profile create, update, pause, resume and withdrawal to write or delete the copy in the same transaction: it must exist, with the profile's exact values and revision, exactly when the profile is active, sharing is on under the current version and website contact is on, and must be absent otherwise. A stale or invented copy is therefore impossible, and pause, withdrawal or turning sharing off removes the member from search in the same write. Changing `DISCOVERY_CONSENT_VERSION` in both the code and the rules hides every older copy from search until its member agrees again.

**Search scope.** Rules cannot tell which group a cross-member query is for, so each search first writes `volunteerFinderScopes/{uid}` (`uid`, `opportunityId`, `groupId`, `updatedAt`; owner-only). The write and every later `get` or `list` of `volunteerDiscovery` re-check, through `finderOpportunityOk`, that the opportunity exists, is `open`, has a future `registrationClosesAt`, is sponsored by that group, and that the searcher is an administrator or holds an active, unexpired `find-volunteers` grant for it while `organizationSettings/control.enabled` is true. Queries must filter `consentVersion ==` the current version and `shareLodge == true` (or `shareCommunity == true` for community-service opportunities), may add `skillIds array-contains`, are ordered by document id and limited to 25 (`INVITATION_LIMITS.searchPage`), and page with **Look further**. Level, availability and commitment narrow the authorized page in the browser (`matchesDiscoveryFilters`); nothing outside the query's scope is ever downloaded. There is no ranking, scoring or automatic matching.

**Registry planning scope.** The same owner-only scope also accepts `opportunityId: null`, `groupId: null` for administrators or an authorized group ID for coordinators, and `serviceScope: lodge | community`. `registryScopeUsable` rechecks the current role or grant and organization switch on every read. The query still filters current consent and scope, returns at most 25 records per page and filters interests, skills, experience and availability client-side over authorized rows. The page is private, clears results on role/account/scope changes and has no download or direct contact feature. My 1907 and the administrator overview link to it.

**Invitations.** `volunteerInvitations/{opportunityId}__{recipientUid}` holds `opportunityId`, `recipientUid`, `recipientName`, `profileId`, `groupId`, `roleId` (or null), `message` (1–300 characters or null; election wording refused by the same pattern as the client), `invitedByUid`, `status`, `version`, `attemptId`, `createdAt`, `updatedAt` and `respondedAt`. The deterministic id gives one invitation per member and date, so repeats, double submits and two coordinators at once meet the first. Rules (`invitationIssued`) require, at creation:
- the inviter's current grant or administrator access and the opportunity checks for its group (`finderOpportunityOk`);
- a role the opportunity offers;
- a current `volunteerDiscovery` copy for the recipient whose `profileId`, display name and lodge or community choice match;
- an invitation `groupId` equal to the opportunity's sponsor at that moment;
- no confirmed registration for the recipient on that date (`invitationRecipientSignedUp`). The organizer learns only that the invitation was refused, with the same message as other ineligible members, never the roster.

Statuses:

| Stored status | Who sets it | Shown as |
| --- | --- | --- |
| `pending` | inviter, at creation or again after a withdrawal | Pending, or No longer available once the opportunity is filled, cancelled, past its closing time or sponsored by another group (`invitationDisplayStatus`; never stored) |
| `declined` | recipient, from `pending` | Declined |
| `registered` | recipient, from `pending` or `declined`, only in a request that also writes the member's registration as `confirmed` (`invitationRegistrationConfirmedNow`: the registration after the request is confirmed and its `updatedAt` is the request time, which only a registration write can set) | Accepted |
| `withdrawn` | a `find-volunteers` holder for the group that still sponsors the date, from `pending` | Withdrawn by organizer |

Invitations are never deleted. Recipients read their own (`recipientUid ==`, newest first, 100 per page). Holders of the group's grant read the group's invitations for one opportunity (`groupId ==` and `opportunityId ==`, 100 per page). Administrators can read and withdraw only their own administrator-issued invitations (marked `administratorSender: true`, and queried by `invitedByUid`), not earlier coordinator invitations. The sponsor check still applies.

**Registration and answers.** `registerForOpportunity` reads the invitation inside its existing transaction and marks it `registered` when it is `pending` or `declined` and its group still sponsors the date (`invitationSponsorCurrent`); capacity, roles and registration rules are untouched, and registering without an invitation works as before. There is no second registration path: the invitation only records the answer alongside the usual sign-up.
- An older registration cannot mark an invitation later, and neither can a cancellation.
- The member's chosen role is stored on the registration; the invitation's suggested role is never applied.
- `registered` records the answer, not the commitment, and is shown as **Accepted**. Cancelling later leaves it unchanged, and signing up again does not change it.
- Both pages say so (`invitationOutcomeNote`, `myInvitationOutcomeNote`). Staffing counts only confirmed registrations and pending invitations, so a cancellation and a new sign-up are reflected at once and an accepted invitation never counts twice.

**Sponsor changes.** Organizers may still change a date's sponsor after invitations exist; access to invitations follows the current sponsor instead.
- Organizer access to an invitation (`get`, `list` and withdrawal) needs a current `find-volunteers` grant for the invitation's `groupId` **and** that group to be the opportunity's sponsor now (`invitationOrganizer`). It is evaluated on every request, so after a change the former group's searchers lose the invitations at once, even with an active grant, and regain them only if the sponsor is moved back.
- Invitations are never copied, re-labelled or moved. The new sponsor's searchers do not see the earlier group's invitations: their list query (`groupId ==` their group) returns only invitations they sent, and a direct read of an earlier one is refused. Because there is one invitation per member and date, they cannot invite a member who already has one for that date (reported as not eligible, revealing nothing more); members never invited to the date can be invited under the new sponsor.
- The recipient keeps the invitation. A pending one is shown as **No longer available**, with a note that another group now runs the date, and the member signs up, if they wish, like anyone else; that sign-up does not mark the earlier invitation. Answers already given stay as recorded. Registrations are unaffected.
- The invite transaction reads the opportunity, so a sponsor change committed meanwhile restarts it and the invitation is refused (`sponsorChangedMessage`); an invitation committed first keeps the group that sponsored the date when it was sent.
- The editor warns organizers changing a saved date's sponsor what happens to any invitations (`sponsorChangeInvitationsNote`). Organizers cannot read invitations, so the note is shown on every sponsor change.
- Locking the sponsor once invitations exist was tried and set aside: the extra check pushed the largest-opportunity organizer save past Firestore's 1,000-expression limit for rules. Evaluating the current sponsor on invitation access gives the same guarantees without touching the organizer save rules.

**Lifecycle review.**

| Change | Effect |
| --- | --- |
| Search scope moved to another opportunity (another window) | Each query is checked against the scope at that moment; a search re-sets its scope and retries once before treating a refusal as lost access |
| Sponsor change | Allowed; the former group loses invitation access at once, the new group sees only invitations it sends, members keep theirs (pending ones shown as no longer available), registrations unchanged |
| Sponsor change during a send | The invite transaction restarts on the changed opportunity and refuses; nothing is written |
| Member narrows or turns off sharing, pauses, withdraws | Searchable copy removed in the same write; no new invitations; existing invitations stay with the member |
| Member withdraws and creates a new profile | New `profileId`; earlier invitations keep the old one and remain answerable; a withdrawn invitation may be re-sent to the new profile |
| Invitation re-sent | Only after a withdrawal, under every creation check |
| Withdrawal and decline at once | Both need `pending` and the next `version`; one wins, the other reports the stored status |
| Registration, cancellation, sign-up again | Answer recorded once, atomically; staffing from registrations |
| Grant revoked, expired, operations off | Search, reads, list and withdrawal refused on the next request; the finder notices within 15 seconds, on focus, at expiry or before any action, and clears everything |
| Opportunity closed or cancelled while working | The next check or action clears the finder; nothing is sent |
| Sponsor or service scope changed while working | Results, selections and preview cleared; the page loads again for the new sponsor or scope, or is refused |
| Access cannot be confirmed (offline, failed check) | Actions blocked and preview removed; results cleared after 60 seconds without confirmation |
| Account switch, late responses | `createAccountScope` and the finder's generation drop answers from an earlier account, request or authorization |

**Store and pages.** `src/lib/firebase/volunteer-invitations-store.ts` takes a Firestore instance (rules tests run the same code); `volunteer-invitations.ts` binds it to the site and refuses writes on preview domains. `invite` is a transaction with an attempt id and server reconciliation (outcomes `invited`, `already-invited`, `declined-earlier`, `registered`, `not-eligible`, `unconfirmed`); `withdraw` and `decline` are idempotent. Up to ten recipients per send (`INVITATION_LIMITS.recipients`) after a preview (`invitationPreviewText`). Pages:

- `/account/find-volunteers/?id=…` (Find Volunteers): staffing per role from `invitationStaffing` (needed, confirmed registrations, pending invitations, remaining; pending never reduces remaining), filters, results with a self-reported notice, invite with suggested role and note, preview, send, and the sent list with answers and **Withdraw**. Reached from the opportunity page and the organizer dashboard, shown only to grant holders.
- `/account/invitations/` (Volunteer invitations): pending and history; **Review and sign up** opens the opportunity with `?role=` preselected only if that role still has places (`suggestedRoleState`), otherwise the page explains it is full or no longer offered and never picks another; **Decline**.
- My 1907 shows one line under Quick access with the pending count, only for members who have any invitation.

Both pages use `createAccountScope`: sign-out, an account switch or a permission error clears them, and late answers are ignored. The member keeps pending invitations and can still sign up or decline.

**Find Volunteers access revalidation.** The finder holds what it was authorized for (`FinderContext`: opportunity, sponsor, service scope) and confirms it with the server (`checkFinderAccess` in `src/lib/volunteers/finder-access.ts`):
- The check reads the opportunity from the server (never the cache; a refused read means it is no longer public, so not open) and the account's own grants. It then lists the invitations for the opportunity and sponsor, which the rules refuse, even when empty, unless operations are on and the `find-volunteers` grant is active, unexpired and for the current sponsor. Members cannot read `organizationSettings/control`, so this read stands in for it.
- It runs before every search, **Look further**, preview, send and withdrawal; every 15 seconds while the page is visible (`FINDER_RECHECK_MS`); on focus, return to the tab and reconnection; and at the grant's expiry. A grant known to have expired ends access even without a server answer, in a hidden tab too.
- A confirmed loss (refusal, revoked or expired grant, operations off, closed or unsponsored opportunity) clears everything. A new sponsor or service scope also clears everything, then loads again, so results found under the earlier sponsor or scope never carry over.
- A check that fails without a refusal (offline, timeout) is not treated as loss, but private actions stay blocked and any preview is removed until access is confirmed. If it cannot be confirmed within `FINDER_UNVERIFIED_GRACE_MS` (60 seconds) of the last confirmation, results are cleared too, and the page loads again once a check succeeds.
- Clearing (`clearPrivate`) empties the DOM, hidden parts included: results, selected names, the preview, the note draft and its error, send outcomes, the sent list, staffing, suggested roles, opportunity details and filters. It also empties memory: rows, selections, cursor, filters, the authorized context, the last confirmation and the expiry timer. Every asynchronous answer carries a generation that clearing advances, so a late search, check or send cannot restore anything. Toasts never contain member names.

Emulator-only hooks drive the browser tests: `armVolunteerInvitationFaultForTests`, and the `finder-check` and `finder-search` points of the shared delay gate (`interest-test-delay.ts`), which hold or fail a check or a search answer.

**Administration.** The group page has a **Find volunteers access** section, the same component as **Website coordinators** with the `find-volunteers` capability (`planCoordinatorGrant`, `planCoordinatorRemoval` and `listCoordinatorGrants` take the capability). It stands alone: `review-interest`, other capabilities and website roles never imply it, while administrators search under their separate, rules-enforced role rather than holding a grant. See [ORGANIZATION.md](ORGANIZATION.md#milestone-3b-find-volunteers-access).

**Not in 3B.** Automatic matching or registration, public or browsable directories, exports, email, SMS or push for invitations, inbox rows (inbox creation stays server-only), free messaging, verification, background checks, waitlists, attendance, hours, appointments, series-wide invitations, and new workspaces.

### Volunteer attendance (milestone 4B)

Organizers record whether each registered member attended one date; members who attended get help logging their own hours with Moose International, which stays the only system of record for hours. There is no local hours record, and no collection or schema for the deferred features in [ROADMAP.md](../ROADMAP.md#future--moose-international-volunteer-reporting-integration).

**State machine** (`src/lib/volunteers/attendance.ts`, defined before the storage): per member per date, Not yet recorded (no document) → Attended or Did not attend; either may be corrected to the other or cleared back to Not yet recorded. Nothing records attendance automatically. Each date of a repeating schedule is its own opportunity, so each has its own attendance.

**Data.** Two subcollections of `volunteerOpportunities/{id}`, kept apart from `registrations` so the sign-up and organizer-save rules are untouched:

| Path | Fields | Readers |
| --- | --- | --- |
| `attendance/{uid}` | `opportunityId`, `uid`, `status` (`attended`, `absent`, `unrecorded`), `version`, `recordedByUid`, `recordedAt`, `lastAuditId`, `createdAt`, `updatedAt` | The member (own document only), volunteer organizers and administrators, and holders of the sponsor's `record-attendance` grant once the date has started |
| `attendanceAudits/{uid}__v{version}` | `opportunityId`, `uid`, `version`, `status`, `previousStatus`, `byUid`, `at` | Volunteer organizers and administrators only; append-only |

No hours, durations, notes, scores or values are stored. Nothing is public, exported or cached by the service worker (the page is under `/account/`).

**Rules** (`attendanceRecorder`, `validAttendanceWrite`, `attendanceAuditPaired`):
- The writer is a volunteer organizer or administrator, or holds an active, unexpired `record-attendance` grant for the opportunity's `groupId` while operations are on. Interest review and find volunteers grants do not qualify. Nobody writes their own document.
- The date has started: the rules compute the start (`opportunityStartsAt`) from `startDate` and `startTime` (midnight when the time is not known) in Eastern time. `easternOffsetHours(y, m, d, hour)` models the switch hour itself, the same way `wallTimeInZoneToUtc` (`src/lib/volunteers/schedule.ts`) resolves it for the site, registration closing and the notification worker: daylight time from 2 a.m. on the second Sunday in March, where the skipped 2 a.m. hour reads as standard time (2:30 is 7:30 UTC, the same instant as 3:30 daylight time), until 2 a.m. on the first Sunday in November, where the repeated 1 a.m. hour reads as daylight time. `tests/volunteer-attendance.test.ts` runs the function text from `firestore.rules` and holds it, `rulesStartInstant` and `attendanceOpensAt` equal to `wallTimeInZoneToUtc` on every date from 2026 through 2032 (midnight, noon and evening) and at every half hour of each transition day and the days around it. The opportunity's status is `open`, `filled` or `completed`.
- A first record (version 1) needs a confirmed registration and a recorded state. A change needs the registration to exist, the next version, the same `createdAt` and a different state. Every write sets `recordedByUid` to the writer, uses server time, and creates the audit for that exact version in the same request. Updates and deletes of audits, and deletes of attendance, are refused.
- `record-attendance` holders may read, for their group's started dates only (`attendanceRosterReader`), the attendance documents and the **confirmed** registrations (a `list` must filter `status == 'confirmed'`), plus a cancelled registration only when it already has attendance to correct. They cannot read other cancelled sign-ups or the attendance audits. Before the start they see nothing. Every read re-checks the current sponsor, the grant's status and expiry, and the operations switch, so a sponsor change, revocation or expiry ends access at the next request. Volunteer organizers and administrators keep their full registration access.
- **Field review.** A registration holds `opportunityId`, `uid`, `status`, `displayName`, `roleId`, `lastAuditId`, `createdAt` and `updatedAt`; its create and update rules refuse any other key, including `email`, so no email address or telephone number is ever stored there. Firestore cannot hide individual fields, so a coordinator's read returns those eight fields; `lastAuditId` points to `volunteerAudits`, which only organizers and administrators can read. The store keeps only `uid`, `displayName`, `roleId` and `status` (`AttendanceRosterEntry`) and drops the sign-up times and audit reference on read. Attendance documents add the state, version and who last changed it, which the page needs to detect conflicts.

**Store.** `src/lib/firebase/volunteer-attendance-store.ts` takes a Firestore instance (rules tests run it). `record` is a transaction that re-reads the opportunity, registration and attendance, refuses a stale `expectedVersion` (`conflict`), applies `planAttendanceChange`, and writes the record and its audit. A lost response is read back: the change is reported only if the stored version, audit id, author and state are this change; otherwise `conflict`, or `unconfirmed` if the read-back fails too. Retrying with the same expected version cannot write twice. Attendance and confirmed registrations are read from the server, 200 at a time; cancelled members who already have attendance are then read one by one.

**Pages.**
- `/account/attendance/?id=…`: opportunity details, the summary (Registered, Attended, Did not attend, Not yet recorded) apart from staffing, and one row per registered member with three buttons (`aria-pressed`). The member's own row is disabled. A member who cancelled after a record was made still appears so the record can be corrected. It uses the 3B revalidation pattern (`checkAttendanceAccess`): server reads before every change, every 15 seconds, on focus, return and reconnection, and at grant expiry; a confirmed loss, a sponsor change or an account change clears names and records from the page and from memory. Toasts never contain names.
- The organizer dashboard roster shows each confirmed name with its attendance and the summary once a date starts, with a **Record attendance** link. The opportunity page shows the same link to organizers and grant holders once the date starts.
- My commitments reads the member's own record for past dates and shows the state. For Attended only, `volunteer-hours-report.ts` renders the collapsed **Report volunteer hours** panel from `reportingAssistance` (`src/lib/volunteers/hours-reporting.ts`): lodge, date, activity, role, sponsor, a factual description of at most 250 characters, a note that attendance does not decide whether the activity can be reported and that eligibility and activity type may need confirmation (`reportingEligibilityNote`), copy, open (the address from `src/lib/volunteer-hours.ts`), copy-and-open (both started inside the click; if the clipboard fails the description is selected, and if the pop-up is blocked the page says so), and the guide. `?report=<id>` opens that panel. It never suggests an official activity type: opportunity records do not establish eligibility under the verified sources, and the guide lists cleaning, repairs, event setup and committee work as unaddressed.

**Optional reminder.** One `volunteer_hours_report` notice in the new `volunteerHoursReporting` preference category; see [NOTIFICATIONS.md](NOTIFICATIONS.md).

**Administration.** The group page has an **Attendance access** section, the same component as **Find volunteers access** with the `record-attendance` capability. See [ORGANIZATION.md](ORGANIZATION.md).

Emulator-only hooks drive the browser tests: `armVolunteerAttendanceFaultForTests`, and the `attendance-check`, `attendance-record` and `mine-attendance` points of the shared delay gate.

### Logging volunteer hours with Moose International

Members log hours in Moose International’s My Membership Record, not on this site. The portal and fallback URLs, labels, and sign-in note live only in `src/lib/volunteer-hours.ts`, and every surface renders them through `src/components/VolunteerHoursAction.astro` (a new tab with `rel="noopener noreferrer"`, an external-link icon, and screen-reader text saying it opens Moose International). The guide at `/learn/volunteer-hours/` opts in with the article front matter `officialAction: volunteer-hours`. The only other page that renders the action is the volunteer board, once near the top. My 1907, My commitments and opportunity detail pages do not repeat it; My commitments offers the attendance-based reporting panel instead. The action is static markup: it stores nothing, reads no account data, and adds no collection or service. It also says that no 1907.fyi account or sign-up is needed to log hours, which covers unscheduled work. A volunteer registration or attendance record is never treated as hours. See [ROADMAP.md](../ROADMAP.md#permanent-boundaries) for what this site will not do with Moose International systems.

## Member navigation and homepage Spotlight

Desktop and mobile menus share the lists in `src/lib/site.ts`. **Our Lodge** at `/our-lodge/` groups existing leadership and membership articles by slug. It resolves links from published guides so each topic keeps its original URL. **More → Updates** retains `/updates/`. The homepage and footer also link there.

`src/lib/spotlight.ts` selects verified, published guides, and at most one reviewed Markdown website update, for the homepage and Updates at build time. Both lists use the same published links and sort by editorial selection date, newest first, then label. Earlier undated selections follow the dated ones. The history tracks featured guides, not snapshots of their contents. See [Rotating the homepage Spotlight](../CONTRIBUTING.md#rotate-the-homepage-spotlight). These links create no Firestore records or notification events.

## Announcements (Firestore)

Short-lived operational notices (kitchen closures, schedule changes, reminders) live in Firestore. Lasting member updates stay Markdown in `src/content/announcements/` at `/updates/[slug]/`; live records never replace them.

| Path | Visibility | Purpose |
| --- | --- | --- |
| `announcements/{id}` | Public only while `published` and inside the `publishAt`/`expiresAt` window; administrators read every state | Title, summary, body, category, origin, pinned flag, schedule, source and verification metadata. No UIDs. |
| `announcementPrivate/{id}` | Administrators only | Creator/updater UIDs and the latest audit pointer |
| `announcementAudits/{auditId}` | Administrators only | Append-only create/update/publish/unpublish/archive summaries |

- **Who manages them.** `administrator` only, at `/admin/announcements/`. Event publishers and volunteer organizers do not inherit announcement management.
- **Lifecycle.** `draft` → `published` → `draft` (unpublish) or `archived`. Delete is refused. Creates use one batch (announcement + private + audit). Updates (edit, publish, unpublish, archive) use a Firestore transaction that re-reads `updatedAt` and rejects stale editors, still writing announcement + private + audit together. Rules require a real announcement mutation in the same operation, and audit `action` / `beforeStatus` / `afterStatus` must match the status transition (`create` / `update` / `publish` / `unpublish` / `archive`). `createdAt`, `updatedAt`, and audit `at` must equal `request.time`. Hosting preview domains cannot write (`assertOperationalMutationsAllowed('Announcement')`).
- **Publication requirements.** Publishing requires `verificationStatus: verified` with a `verifiedDate`. A published `lodge-official` announcement needs an `https` source URL. Validation rejects HTML and script markup; bodies use a small Markdown subset (headings, paragraphs, lists, bold, http(s) links) rendered with DOM text nodes, never `innerHTML`.
- **Election policy.** The admin form shows `electionEditorialPolicy`, warns when the text looks like election content, and asks for confirmation before publishing it. Announcements must not carry candidate information, campaign materials, nominations, election schedules, open positions, or results.
- **Public surfaces.** `/updates/` groups live announcements and Markdown updates by category below Spotlight history. Empty categories stay hidden. Live lists load 100 at a time. Pinned public notices also appear below the homepage guides. Unpinning keeps the notice in Updates for its remaining public lifetime. Expired, archived and unpublished notices stay out of public history. Detail pages are `/updates/announcement/?id=…`.

### Announcement visibility

The notification scheduler does not publish, unpublish, expire, or otherwise rewrite announcement `status`. Visibility is decided at read time by comparing `publishAt` and `expiresAt` with the current time, both in client queries and in rules (`request.time`).

- Every document always has `publishAt` and `expiresAt` timestamps so queries and rules can range over them. “Publish now” stores the server commit time. “No expiration” stores the sentinel `2100-01-01T00:00:00Z`.
- Public list queries must prove the rule from their filters, so they use `status == published`, `publishAt <=` a bound slightly in the past, and `expiresAt >` a bound slightly in the future. A newly live notice can take about 5 seconds to appear in lists, and a notice disappears from lists up to about 60 seconds before it expires. A permission-denied query is retried once with 15-minute margins to absorb a badly skewed device clock.
- Reads by id (detail pages) use `request.time` directly and switch exactly at the boundaries.
- A page that is already open does not re-query when a notice starts or expires. Visitors see the change on their next load.
- Composite indexes cover `status + publishAt + expiresAt`, with `pinned` or `category` for the homepage and per-category lists, or `groupId` for a committee page. `announcementAudits` are indexed by `announcementId + at`.

## Notifications

Blaze is active for this worker. Region is `us-central1` (Firestore `nam5`). The budget target is about $5 per month with min instances at 0 and a 5-minute schedule. Full IAM, dry-run, kill switch, and provisioning steps are in [NOTIFICATIONS.md](NOTIFICATIONS.md).

Cloud Scheduler calls `POST /v1/tick` with an OIDC token for `notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com`. Cloud Run (`notifications-runtime`) then:

1. Returns immediately when the kill switch is on (`NOTIFICATIONS_KILL_SWITCH` or `notificationOps/control.killSwitch`).
2. Pages volunteer registrations, volunteer attendance records and saved calendar items. The reconciler writes `reminderWork` with a deterministic id. Clients cannot create those jobs (`allow read, write: if false`).
3. Fans out visible pinned announcements through `announcementDispatch`. That path does not change announcement `status`.
4. Claims due work and writes an inbox row. When `pushOptIn` is true, it sends an FCM payload of title, body, and a same-origin href. A dry run does neither (see below).
5. Reconciles calendar and volunteer drafts and, when the matching administrative category is on, notifies currently authorized reviewers with a link to the review page.
6. On `notifications-api`, accepts `POST /v1/test-push` and Hosting `POST /notifications/v1/test-push` for the signed-in member’s current enrolled device only. The route never returns an FCM token and never targets another account. The private processor does not serve that route. `GET /health` reports the deployed commit, Cloud Run revision, and service mode. The service does not start without a valid mode.

Quiet hours use `America/New_York`. A notice inside the window waits until the window ends. It is not dropped. Election-pattern title or body is suppressed and is never written to an inbox.

Dry run (`NOTIFICATIONS_DRY_RUN` or `notificationOps/control.dryRun`) runs the same steps against an in-memory copy-on-write overlay of Firestore. It reads live preferences, sources, devices, and queue state. It writes only `notificationDryRuns/*`, which holds simulated deliveries, simulated `reminderWork` and `announcementDispatch` changes, and dry-run cursors. It does not reconcile into, claim, finish, or recover leases on live `reminderWork`. It does not touch `announcementDispatch`, `notificationDeliveries`, inbox rows, or the cursors on `notificationOps/control`. FCM is not called. Production deploys stay in dry run until Scott sets `NOTIFICATIONS_DRY_RUN` to `false`. Details are in `services/notifications/README.md`.

Preview and pull-request workflows do not deploy this service and do not send real notifications. The deploy workflow is `workflow_dispatch` plus a main-branch push that changes `services/notifications/**`, the workflow file, or the deploy-report script. Editorial-only merges do not run it. Cloud Run deploy runs only when `NOTIFICATIONS_PRODUCTION_DEPLOY` is `true` and the WIF variables are present. A main-branch push also requires `NOTIFICATIONS_DEPLOY_ENABLED=true`. A successful Hosting release does not update this service. Confirm `deployed=true` and `GET /health`.

## ChatGPT connector (MCP)

`services/mcp` lets administrators and event publishers search the calendar and prepare drafts from ChatGPT, and lets administrators and volunteer organizers do the same for volunteer opportunities. Calendar permission and volunteer permission stay independent. It is provisioned as two Cloud Run services, independent of Hosting. A website release does not update the ChatGPT endpoint. Details, setup and cost are in [MCP.md](MCP.md). Calendar search returns only events with an occurrence in the requested range. The calendar security review is in [MCP-calendar-security.md](MCP-calendar-security.md).

- Two Cloud Run services from one image: `mcp-auth` (OAuth 2.1 with PKCE, opaque hashed tokens in the separate `mcp-auth` Firestore database) and `mcp` (MCP Streamable HTTP tools). Neither uses the Admin SDK for calendar or volunteer data.
- The tool service signs a custom token for the synthetic uid `mcp_<memberUid>` and uses the Firebase client SDK, so every calendar and volunteer read and write is evaluated by `firestore.rules` against the member's current role, the connection's scopes and the `mcpSettings/control` switches.
- Writes are drafts only, use the existing atomic record, private companion and audit batch (with `via: 'mcp'`), and are idempotent and version-checked. Calendar publication stays in `/admin/calendar/`. Volunteer publication stays in `/admin/volunteers/`. ChatGPT cannot register volunteers or read rosters, contact details, attendance or hours.
- Members approve connections at `/account/connected-apps/authorize/` and manage them at `/account/connected-apps/`. Both are shown only when the build sets `PUBLIC_MCP_AUTH_URL`.

## Security rules posture

Authorization is enforced in `firestore.rules`:

- Unauthenticated clients cannot read or write profiles.
- A user may create only their own document with `role == "member"`.
- A user may update their own display fields but cannot change `role`, `email`, or `lastRoleAuditId`.
- Only `administrator` may list users. Browser clients may change another account only among assignable website roles, without touching identity fields, and only with a matching append-only `userRoleAudits` document in the same operation. Administrator elevation/demotion and self-role changes are refused in rules.
- `users/{uid}/savedItems/{itemId}` are owner-read/list/create/delete only (no admin inheritance). Create requires a deterministic id, typed payload, and `savedAt == request.time`; updates are refused.
- `userRoleAudits` are administrator-read and append-only create; they store UIDs, roles, reason, and timestamp only (no emails or display names).
- `calendarEvents` are public fields only (no administrative UIDs). Anonymous clients may read published/cancelled records; create/update require `event-publisher` or `administrator`, schema validation, and a matching audit + private metadata in the same batch (`getAfter` / `existsAfter`). Verified events need a `verifiedDate` no later than today in America/New_York (the editor fills in today when an event is marked verified, and the editor can set an earlier date) and an attributed source, and official events can be published or cancelled only once verified. `sourceMedium` is `online` (the default for legacy records, attributed by an http(s) `sourceUrl`), `offline`, or `direct-confirmation`. The last two are attributed by a public `sourceAttribution` description (3–240 characters, no email addresses or phone numbers), and the link is optional. The audit summary records the verification and its source, and the audit's actor identifies the editor who confirmed directly. An optional `groupId` names a related committee or group, checked by `groupSponsorAllowed` like a volunteer opportunity's sponsor ([ORGANIZATION.md](ORGANIZATION.md#committee-related-activity-c7)).
- `calendarEventPrivate` holds UIDs and the latest audit pointer; manager-only.
- `calendarEventAudits` are manager-read and append-only create; never public.
- `volunteerOpportunities` follow the same public/private split. Anonymous clients may read public statuses; create/update require `volunteer-organizer` or `administrator` (not event publishers alone), schema validation, and paired private + audit writes.
- Registrations are self-writable only for the signed-in UID, with atomic capacity validation. Rosters are manager-only. Audits never store personal contact details.
- `announcements` are readable by anyone only while published and inside their time window. Create/update require `administrator`, schema validation, and paired private + audit writes that mutate the announcement in the same operation. Audit actions must match the real status transition. Audits are append-only; delete is refused. The optional `groupId` follows the same rule as a calendar event's.
- `users/{uid}/notificationPreferences/settings` is owner read/write. Administrators do not inherit it. Deletes are refused.
- `users/{uid}/notificationDevices/{deviceId}` is owner-only, including the FCM registration token.
- `users/{uid}/volunteerSkills/{profile|contact}` (milestone 3A) are readable and writable only by their owner with a valid website account; 3B leaves this unchanged. There is no list or collection-group access for anyone, and no role, coordinator grant or administrator inherits them. Rules check exact fields, types, lengths, ids, levels and choices, the same `profileId` and revision on both documents after every write, an unchanged `profileId` on update, the current consent version for active profiles, and that deletion removes both.
- `users/{uid}/notifications/{id}` inbox rows are created by the Cloud Run service. The owner may read them and set `readAt` or `dismissedAt` only.
- `reminderWork`, `notificationDeliveries`, `notificationOps`, and `announcementDispatch` deny all client access. The runtime service account uses the Admin SDK. Browser clients cannot create reminder jobs.
- Hosting preview domains cannot mutate calendar, volunteer, announcement, or website-role records in the client; emulator writes remain available for tests. Preview does not deploy notification infrastructure and does not send real notifications.
- Organization collections (`organizationSettings`, `organizationGroups`, `organizationPositions`, `organizationAssignments`, `organizationSeats`, `organizationVacancies`, `organizationEvidence`, `organizationGrants`, `organizationAudits`) are private. Administrators read everything. Anyone else needs an active, unexpired `organizationGrants/{uid}__{groupId}` naming a specific capability (`read-group-config`, `manage-group-config`, `read-assignments`, `propose-assignments`, `read-evidence`, `record-evidence`) for that one group; `read-assignments` covers proposed and current terms only, `read-evidence` covers group evidence only, and ended or voided assignments, assignment evidence, audits, vacancies, seats and lodge settings stay administrator-only. `organizationSettings/control.enabled == true`, which only the Admin SDK can set, is required for every write and every delegated read. Each write increments `version`, sets `lastAuditId`, and creates the matching append-only `organizationAudits` entry in the same operation; the audit's changed field names must equal the real diff. Deletes are refused everywhere. A record cites one evidence record, which the rules check names that record, its group, and a date no later than the verification. Verification and publication are stamped with the version they apply to and lapse on any material change without a fresh administrator review. Seat locks and position counters refuse conflicting holders, seat limits, and retirement while a seat is held or a vacancy is open; Trustee-dependent seats need a verified, matching Trustee structure. Grant holders never verify, activate, end, publish or recognize. Details, the permission matrix and the emergency revocation procedure are in [ORGANIZATION.md](ORGANIZATION.md#phase-b4-operational-data-foundation).
- Milestone 1A adds two collections. `organizationPublicGroups/{groupId}` is publicly readable only through its review date (checked against server time; directory queries must filter on `visibleUntil`, and administrators and the group’s configuration managers can still read an expired one to maintain it) and holds only an approved group’s name, classification, recognition, operating status, local summary, recruitment without the chair mode, approved version and review date; rules accept it only as an exact copy of the approved, verified, current group, and refuse a group save that would leave a stale one. `organizationInterests/{uid}__{groupId}` is one expression of interest per account and group, written only by its owner while operations are enabled and the group’s public recruitment is open for that mode and date, readable by its owner and administrators, and never deleted. Organization grants confer no interest access. See [ORGANIZATION.md](ORGANIZATION.md#milestone-1a-committee-sign-ups).
- Milestone 1B adds no collection. It adds the `review-interest` grant capability and three fields to each expression of interest: `coordinatorSharing` and a consented contact snapshot (`contactName`, and `contactEmail`, which must equal the signed-in token’s email). A coordinator may `get` or `list` a request only when it is `submitted`, shared, and for a group where the coordinator holds an active, unexpired `review-interest` grant while operations are enabled. Queries must filter on all three conditions. Coordinators get no access to `users/{uid}`, group records, evidence, audits, other grants or settings. Withdrawal and **Stop sharing** clear the snapshot, and requests saved before 1B stay unshared. Administrators designate, renew and remove coordinators from the group page through the existing audited grant transactions; the coordinator list is a paged server query (`listCoordinatorGrants`, with its own composite index). Sharing decisions are tied to the request revision the member reviewed, and the open queue reconciles with the server at each unchanged access check. See [ORGANIZATION.md](ORGANIZATION.md#milestone-1b-committee-coordinator-work-queue).
- Milestone 3B adds three collections and the `find-volunteers` grant capability. `volunteerDiscovery/{uid}` is a minimal searchable copy that the profile's owner must write or delete with every profile write, exactly matching the profile and present only while the profile is active, sharing under the current notice and reachable on the website; others may read it only through a current search scope, filtered by the current notice and the opportunity's lodge or community scope, 25 at a time. `volunteerFinderScopes/{uid}` is owner-only and names one open opportunity of a group the owner holds `find-volunteers` for; it is re-checked on every search. `volunteerInvitations/{opportunityId}__{uid}` is created only by a current grant holder for an eligible, currently searchable recipient who is not already signed up, for the group that sponsors the date at that moment. The recipient may decline it, or mark it registered only in the same request as a write confirming their registration. Grant holders for the group that still sponsors the date may read it and withdraw it while pending, so moving the sponsor neither leaves access with the former group nor passes it to the new one. It is never deleted. The registry extension grants administrators separate search access under renewed consent and access to their own administrator-issued invitations; other roles and capabilities do not inherit search access. See [Skills search and invitations](#skills-search-and-invitations-milestone-3b).
- Milestone 4B adds two subcollections of `volunteerOpportunities` and the `record-attendance` grant capability. `attendance/{uid}` is readable by its member, by volunteer organizers and administrators, and by `record-attendance` holders for the sponsor once the date has started; it is written only by those organizers and holders, never for their own registration, after the start, with the next version and a paired append-only `attendanceAudits` entry that only organizers and administrators read. The same holders may read the started date's confirmed registrations, and a cancelled one only when it already has attendance. Nothing in it is public. See [Volunteer attendance](#volunteer-attendance-milestone-4b).
- The leadership directory adds `organizationLeaders/{slot}`, an administrator-only draft, and `organizationPublicLeaders/{slot}`, a public copy holding only the display name, the biography fields, and the portrait path and description. It also adds the `leader` audit target. Draft writes need the administrator role and the organization release control, increment the version and pair with an audit. Changing the person requires an empty biography and no portrait. The public copy can only be written as an exact copy of the draft at the version being published, and deleted only when the draft is unpublished. Entries never reference website accounts. See [ORGANIZATION.md](ORGANIZATION.md#leadership-directory).
- The MCP connector's principal (`mcp_<memberUid>` with an `mcp` token claim) has no profile and inherits nothing: `signedIn()` and `isSelf()` exclude it, a calendar-only connection has no public reads outside the calendar, and `storage.rules` denies it everything. With `calendar.read` alone it may read only published and cancelled events. With `volunteer.read` alone it may read only public volunteer statuses. Calendar writes need `calendar.draft` and an `administrator` or `event-publisher` role. Volunteer writes need `volunteer.draft` and an `administrator` or `volunteer-organizer` role. Both require `mcpSettings/control.enabled` (and `writesEnabled` for writes) and draft status before and after. MCP calendar drafts can never be verified or carry a `verifiedDate`. MCP volunteer drafts can never be verified or carry a `verifiedDate`, cannot publish a restricted Facebook source, cannot set `sourceReleaseConfirmed`, and cannot carry election material. A volunteer MCP connection can get a private opportunity record, but volunteer audits and private-record lists stay organizer-only. MCP audits must carry `via: 'mcp'` and the `previousAuditId` they follow. `mcpRequests` holds the idempotency record written in the same batch as each MCP create or edit. A volunteer MCP mutation must create a newly created request record matching the operation type, opportunity id, member and grant. An existing record, including a calendar record, cannot be reused, and a calendar request cannot authorize a volunteer mutation or the reverse. The audit status must match the opportunity status. `mcpSettings` is written only with the Admin SDK. See [MCP.md](MCP.md).
- Unknown collections deny all access until a later increment adds them deliberately.

`storage.rules` covers Cloud Storage, which holds leadership portraits only. Administrators may upload a processed WebP or JPEG of at most 1 MB to private staging, for the person the draft currently names. Administrators copy the draft's current portrait to the public path. Anyone may read a public portrait only while the published directory entry names it. Nothing is listable, the current and published portraits cannot be deleted, and every other path is denied. The rules read `users/{uid}` and the leadership records through Firestore, using at most two lookups per request. Storage is not provisioned in production until Scott approves it ([DEPLOYMENT.md](DEPLOYMENT.md#leadership-portraits-cloud-storage-requires-approval)).

Emulator tests in `tests/firestore.rules.test.ts` and `tests/rules/` cover allowed and denied operations. Run `npm run test:rules` (requires Java for the Firestore and Storage emulators).

## What this design refuses

Rendering rules from memory would imply certainty the editors do not have. Copying a lodge membership roll or executive-session material into this project is out of bounds. Analytics and paid third-party trackers stay out. Permanent service-account key files stay out. Self-service privilege elevation stays out. Collecting Moose International credentials, automating its sign-in, scraping its records, replaying its requests, or submitting hours for a member stays out, and so does a local volunteer-hours database. See [ROADMAP.md](../ROADMAP.md).
