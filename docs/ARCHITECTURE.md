# Architecture

1907.fyi is a static site today. The browser is the client. There is no application server, database, or member account in the foundation build.

Authentication, Firestore, and the `/admin` portal are planned later. They are not part of the current pull request. Public browsing stays available without signing in. See [ROADMAP.md](../ROADMAP.md) for the increment order.

## Stack

- Astro 7.3.8 renders pages at build time. Astro 7.4 and later require Node.js 22.22 or newer. This project stays on 7.3.8 so it builds on Node 22.12 and above, including the 22.16 environment used while it was created. Upgrade Astro and Node together.
- TypeScript, checked with `astro check`.
- Tailwind CSS 4, configured in `src/styles/global.css`.
- Content collections in `src/content.config.ts`, with Zod schemas in `src/lib/schemas.ts`.
- Pagefind indexes `dist/` after `astro build`. Search runs in the browser.
- A hand-written service worker in `public/sw.js` provides the installable app shell and offline fallback.
- Vitest covers rules that do not need a browser. `scripts/validate-links.mjs` checks the built HTML.
- GitHub Actions runs those checks. Classic Firebase Hosting is configured for project and site `fyi-7fa4a`. Deploys use Workload Identity Federation plus the Firebase CLI; setup stays documented in [DEPLOYMENT.md](DEPLOYMENT.md) until an owner runs `scripts/setup-firebase-hosting-wif.ps1`.

Fonts are Source Sans 3 and Source Serif 4, self-hosted through Fontsource so the public site does not depend on a third-party font host. The approved logos live in `public/brand/`: `logo-light.svg` for light backgrounds, `logo-dark.svg` for dark backgrounds, and `logo-navy.svg` for a navy plate. Matching PNG files sit beside them. The header and footer use `logo-dark.svg` because those bars stay navy in both themes. Do not redraw these files. They are not a Moose emblem.

`public/favicon.svg`, `public/favicon.ico`, the 16px and 48px favicons, and `public/apple-touch-icon.png` are the supplied icon files. `npm run icons` rebuilds only the files that are derived from those sources: `favicon-32x32.png` (taken from the 32px frame inside `favicon.ico`), the PWA PNGs in `public/icons/`, and `og.png` at 1200 by 630. The social image places `logo-dark.svg` on deep navy and adds the site description in a system sans-serif, because the SVG rasterizer cannot load the self-hosted Source Sans 3 WOFF. The live pages still use Source Sans 3. The manifest points at the 192px icon, the 512px icon, and the maskable 512px icon.

Color roles live in `src/styles/global.css` and `src/lib/brand.ts`. Text and interface pairs are checked against WCAG AA. Brand amber and river blue are not used as small text on the sand background, because those pairs do not pass.

## Two content planes

Keep educational and governance material separate from operational lodge data.

| Plane | Source of truth | Examples | Who changes it |
| --- | --- | --- | --- |
| Static educational and governance | Markdown in `src/content/`, schemas in `src/lib/schemas.ts`, built into `dist/` | Learning articles, meeting explainers, election guides, resource links, site-editorial pages | Editors through git pull requests |
| Dynamic operational | Planned Firestore collections (not implemented yet) | Calendar events, volunteer opportunities, registrations, short-lived announcements | Organizers, editors, and administrators through `/admin` and member-facing forms |

Reusable UI (calendar board, volunteer cards, forms, permission matrix) should keep taking plain TypeScript shapes from `src/lib/calendar.ts`, `src/lib/coordination.ts`, and `src/lib/access.ts`. A later Firestore adapter can fill those shapes without redesigning the pages. Markdown-backed educational pages continue to use content collections and do not move into the database.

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

## Search

Pagefind is the production search engine. The dev server and a failed Pagefind load fall back to a title-and-description list embedded in the search page. That list is built from the same visibility rules as the rest of the site, so production HTML does not include draft titles.

## Calendar and volunteers

The calendar is one list built at build time from two collections. Events use the categories official lodge business, social, volunteer, and committee. Volunteer requests are a separate collection and are added to that list as the volunteer category, including each date of a weekly or monthly series. A volunteer page does not require a committee seat.

Official listings are the `official` category. The page says they are read-only for members and shows the source. `canEditOfficialListing()` in `src/lib/access.ts` is false for every role because `persistenceAvailable()` is false. The permission table still records which roles will be allowed to create, change, or cancel a published official listing once accounts exist.

Demonstration content is published on purpose so the month, agenda, and upcoming views can be tried. It is labeled in the schema, on the page, and in the demonstration ICS file. The lodge ICS file omits it. Confirmed volunteer counts on demonstrations are required to be zero. Sign-up, cancellation, and member-request forms call `preventDefault` and show a sentence from `src/lib/coordination.ts` that says nothing was recorded. They do not write `localStorage`, and they do not add calendar attendees.

Interfaces in `src/lib/coordination.ts` reserve shapes for a later request queue, sign-up, hour entry, and reminder preference. The organizer page at `/volunteer/dashboard/` renders the current listings and states that approval, reminders, and hours are not connected.

When Firestore arrives, the same list views should read operational records through those interfaces. Verified educational Markdown stays in git.

## Planned: authentication, roles, and `/admin`

Not implemented in the foundation pull request.

- **Public access.** Anyone can read the educational site and published operational listings without signing in.
- **Firebase Authentication.** Sign-in is for write actions and for the administrative portal. It is not a Moose International membership directory.
- **Roles.** Registered user, organizer, editor, and administrator. Extend or map `src/lib/access.ts` so UI components keep asking the permission helpers instead of hard-coding role names.
- **`/admin`.** A protected route for organizers, editors, and administrators. Unauthenticated visitors do not enter. Public navigation does not treat `/admin` as a primary destination.
- **Firestore.** Holds calendar events, volunteer opportunities, registrations, and operational announcements. Educational and governance Markdown remains source-controlled.

## What this design refuses

Rendering rules from memory would imply certainty the editors do not have. Copying a lodge membership roll or executive-session material into this project is out of bounds. Analytics and paid third-party trackers stay out. A database and accounts are planned only for operational coordination, in separate increments, and only with the privacy limits in the published Privacy page. See [ROADMAP.md](../ROADMAP.md).
