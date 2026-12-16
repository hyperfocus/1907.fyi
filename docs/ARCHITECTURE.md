# Architecture

1907.fyi is a static site today. The browser is the client. There is no application server, database, or member account in the foundation build.

**Public browsing does not require authentication.** Firebase Authentication, Firestore, and the protected portal at `/admin` are planned later and are **not** part of the current pull request. See [ROADMAP.md](../ROADMAP.md) for increment order.

## Stack

- Astro 7.3.8 renders pages at build time. Astro 7.4 and later require Node.js 22.22 or newer. This project stays on 7.3.8 so it builds on Node 22.12 and above, including the 22.16 environment used while it was created. Upgrade Astro and Node together.
- TypeScript, checked with `astro check`.
- Tailwind CSS 4, configured in `src/styles/global.css`.
- Content collections in `src/content.config.ts`, with Zod schemas in `src/lib/schemas.ts`.
- Pagefind indexes `dist/` after `astro build`. Search runs in the browser.
- A hand-written service worker in `public/sw.js` provides the installable app shell and offline fallback.
- Vitest covers rules that do not need a browser. `scripts/validate-links.mjs` checks the built HTML.
- GitHub Actions runs those checks. Classic Firebase Hosting is configured for project and site `fyi-7fa4a`. Deploys use Workload Identity Federation plus the Firebase CLI; setup stays documented in [DEPLOYMENT.md](DEPLOYMENT.md) until an owner runs `scripts/setup-firebase-hosting-wif.ps1`.

Typography uses Source Sans 3 only, self-hosted through Fontsource so the public site does not depend on a third-party font host. Do not introduce a second display face without an explicit design decision. The approved logos live in `public/brand/`: `logo-light.svg` for light backgrounds, `logo-dark.svg` for dark backgrounds, and `logo-navy.svg` for a navy plate. Matching PNG files sit beside them. The header and footer use `logo-dark.svg` because those bars stay navy in both themes. Do not redraw these files. They are not a Moose emblem.

`public/favicon.svg`, `public/favicon.ico`, the 16px and 48px favicons, and `public/apple-touch-icon.png` are the supplied icon files. `npm run icons` rebuilds only the files that are derived from those sources: `favicon-32x32.png` (taken from the 32px frame inside `favicon.ico`), the PWA PNGs in `public/icons/`, and `og.png` at 1200 by 630. The social image places `logo-dark.svg` on deep navy and adds the site description as **outlined** Source Sans 3 paths from `scripts/fonts/SourceSans3-Regular.otf`, so generation is deterministic across Linux CI and local machines. The manifest points at the 192px icon, the 512px icon, and the maskable 512px icon.

Color roles live in `src/styles/global.css` and `src/lib/brand.ts`. Text and interface pairs are checked against WCAG AA. Brand amber and river blue are not used as small text on the sand background, because those pairs do not pass.

## Two content planes

Keep educational and governance material separate from operational lodge data. Components must not mix the two sources of truth.

| Plane | Source of truth | Examples | Who changes it |
| --- | --- | --- | --- |
| Static educational and governance | Markdown in `src/content/`, schemas in `src/lib/schemas.ts`, built into `dist/` | Learning articles, meeting explainers, election guides, resource links, site-editorial pages | Editors through git pull requests |
| Dynamic operational | Planned Firestore collections (**not implemented**) | Calendar events, volunteer opportunities, registrations, short-lived announcements | Organizers, editors, and administrators through `/admin` and member-facing forms |

Verified educational and governance Markdown stays source-controlled forever. Operational records that need live capacity, rosters, or frequent edits move to Firestore in a later increment. Do not rewrite lasting governance text into the database.

## Reusable components and data interfaces

Pages and components should depend on plain TypeScript contracts, not on a storage technology.

| Module | Responsibility |
| --- | --- |
| `src/lib/calendar.ts` | `Schedulable`, `CalendarOccurrence`, month grouping, and occurrence expansion used by calendar and ICS views |
| `src/lib/coordination.ts` | Volunteer request, sign-up, hours, and reminder shapes, plus the “nothing was recorded” attempt messages used while persistence is off |
| `src/lib/access.ts` | Role permission matrix and helpers such as `canEditOfficialListing()` / `persistenceAvailable()` |
| `src/lib/schemas.ts` / content collections | Front-matter validation for Markdown educational and (today) demonstration operational files |

A later Firestore adapter should map documents into those same shapes so calendar boards, volunteer cards, forms, and permission checks do not need a redesign. Markdown-backed educational routes continue to use Astro content collections and never go through that adapter.

Until Authentication and Firestore exist:

- `persistenceAvailable()` remains `false`
- Every visitor is treated as an unauthenticated member
- Forms call `preventDefault` and show coordination messages; they do not write `localStorage` or create commitments

## Content and publication

Components do not contain lodge rules. Rules, lasting notices, and resource descriptions are Markdown files with typed front matter.

`isVisible()` in `src/lib/publish.ts` drops drafts when `import.meta.env.PROD` is true. Dynamic routes call that helper, so draft URLs are not generated, not listed, and not indexed by Pagefind. In development, drafts render with a banner so editors can read them.

Schemas reject a published entry that has no `verifiedDate`. They also reject a published external-authority article, official announcement, event, or resource that has no source URL. Tests repeat that check on disk so a schema bypass is still caught.

Dates are `YYYY-MM-DD` strings. They are formatted in local calendar arithmetic so a date does not slip backward by a day in United States time zones.

## Freshness and the service worker

Governance pages go stale if a cache is allowed to win. The service worker uses **network-first** for document navigations, with a four-second timeout and then a cached copy. If neither is available, it serves `/offline/`, a self-contained page that does not depend on hashed CSS.

Hashed files under `/_astro/` are cache-first. The Pagefind index and `sw.js` are network-first. Other static files use stale-while-revalidate.

`CACHE_VERSION` namespaces those caches. Activating a new worker deletes caches from older versions. The update banner appears when a new worker is installed and a previous one was already controlling the page. It asks the member to refresh. It does not reload the page by itself.

The service worker is registered only in production builds, so `npm run dev` is not cached.

Firebase Hosting, when it is used, sends `Cache-Control: no-cache` for HTML and the service worker, and a long immutable cache for `/_astro/**`. That matches the worker: online readers revalidate documents; fingerprinted assets can stay cached.

## URLs and metadata

`trailingSlash` is `always`, matching Firebase’s `trailingSlash: true`. Article URLs follow the section: `/learn/…/`, `/meetings/…/`, `/elections/…/`, `/get-involved/…/`, `/about/…/`, plus `/updates/…/`, `/calendar/…/`, `/volunteer/…/`, and `/resources/…/`.

Each page sets a title, description, canonical URL, Open Graph tags, and a WebSite or Article JSON-LD object. `@astrojs/sitemap` writes the sitemap from the built routes and omits `/offline/`. The 404 page is `noindex`.

`/admin` is reserved for a later protected portal. It is not implemented and must not appear in primary public navigation until that increment ships.

## Search

Pagefind is the production search engine. The dev server and a failed Pagefind load fall back to a title-and-description list embedded in the search page. That list is built from the same visibility rules as the rest of the site, so production HTML does not include draft titles. Pagefind indexes the static educational shell; operational Firestore records are not part of that index today and would need an explicit search design if they should be findable later.

## Calendar and volunteers

The calendar is one list built at build time from two collections. Events use the categories official lodge business, social, volunteer, and committee. Volunteer requests are a separate collection and are added to that list as the volunteer category, including each date of a weekly or monthly series. A volunteer page does not require a committee seat.

Official listings are the `official` category. The page says they are read-only for members and shows the source. `canEditOfficialListing()` in `src/lib/access.ts` is false for every role because `persistenceAvailable()` is false. The permission table still records which roles will be allowed to create, change, or cancel a published official listing once accounts exist.

Demonstration content is published on purpose so the month, agenda, and upcoming views can be tried. It is labeled in the schema, on the page, and in the demonstration ICS file. The lodge ICS file omits it. Confirmed volunteer counts on demonstrations are required to be zero. Sign-up, cancellation, and member-request forms call `preventDefault` and show a sentence from `src/lib/coordination.ts` that says nothing was recorded. They do not write `localStorage`, and they do not add calendar attendees.

Interfaces in `src/lib/coordination.ts` reserve shapes for a later request queue, sign-up, hour entry, and reminder preference. The organizer page at `/volunteer/dashboard/` renders the current listings and states that approval, reminders, and hours are not connected.

When Firestore arrives, the same list views should read operational records through the calendar and coordination interfaces. Verified educational Markdown stays in git.

## Planned: authentication, roles, Firestore, and `/admin`

**Not implemented in the foundation pull request.** Separate increments should deliver:

1. **Public access without authentication.** Educational pages and published operational listings remain readable while signed out.
2. **Firebase Authentication.** Sign-in unlocks write actions and `/admin`. It is not lodge membership verification.
3. **Role-based authorization.** Registered user, organizer, editor, and administrator. Map to `src/lib/access.ts` (`member`, `volunteer-organizer`, `event-publisher`, `administrator`) so components keep using permission helpers.
4. **Protected `/admin`.** Organizers, editors, and administrators only. Unauthenticated visitors are refused. Public chrome does not promote the portal.
5. **Firestore for operational data.** Calendar events, volunteer opportunities, registrations, and short-lived announcements. Educational and governance Markdown remains source-controlled in `src/content/`.

Hosting stays classic Firebase Hosting for the static shell. Auth and Firestore attach in later increments without replacing that model with a custom application server.

## What this design refuses

Rendering rules from memory would imply certainty the editors do not have. Copying a lodge membership roll or executive-session material into this project is out of bounds. Analytics and paid third-party trackers stay out. A database and accounts are planned only for operational coordination, in separate increments, and only with the privacy limits in the published Privacy page. See [ROADMAP.md](../ROADMAP.md).
