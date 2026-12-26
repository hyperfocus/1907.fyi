# 1907.fyi

An independent educational and community resource for members of Lacey Moose Lodge #1907 in New Jersey.

**Your Lodge. Your Membership.**

1907.fyi is an independent educational and community resource created for members of Lacey Moose Lodge #1907. It is not an official website of Lacey Moose Lodge or Moose International and is not affiliated with or endorsed by either organization.

The site is a static Progressive Web App served by classic Firebase Hosting. Optional Google sign-in and Firestore power `/account/`, `/admin/`, live calendar events, and volunteer opportunities. Public educational pages stay readable without authentication. Pages that state a rule stay in draft until an editor has checked them against an official source.

## Built with artificial intelligence

1907.fyi is built entirely with AI under human direction, including its cloud infrastructure, application, design, security controls and educational content.

- **ChatGPT** coordinates project planning, architecture, research, editorial work and engineering review.
- **Cursor** implements application features, infrastructure, fixes and automated tests.
- **Muse** helps identify community updates, events and volunteer requests for editorial review.

AI-generated changes are reviewed through the existing contributor workflow. Human approval remains required for publication, merge and production deployment. Community-source findings are not automatically published. See the [About page](https://1907.fyi/about/), [editorial standards](https://1907.fyi/about/editorial-standards/) and [permanent AI governance policy](AGENTS.md#permanent-ai-governance-policy).

## Requirements

- Node.js 22.12 or newer. This project pins Astro 7.3.8 because Astro 7.4 and later require a newer Node than 22.16. See [Architecture](docs/ARCHITECTURE.md).
- npm 10 or newer.

## Local development

```bash
npm install
npm run dev
```

The dev server prints a local address, usually `http://localhost:4321/`. Draft pages are visible in development and are marked **Draft**. They are omitted from `npm run build`.

Search on the dev server filters titles and descriptions. Full-text search is built with the production site. To try it:

```bash
npm run build
npm run preview
```

Then open `/search/`.

## Content authoring

Editorial content lives in `src/content/`, separate from components:

| Folder | What it holds |
| --- | --- |
| `src/content/articles/` | Learning Center, meetings, participation, and policy pages |
| `src/content/announcements/` | Member updates |
| `src/content/events/` | Calendar entries: official lodge business, social events, volunteer events, committee activities, and other events |
| `src/content/volunteers/` | Demonstration volunteer listings only. Live opportunities live in Firestore via `/admin/volunteers/` |
| `src/content/resources/` | Links to official documents and public references |

Start from `content-templates/article.md`. Every file needs front matter validated by `src/lib/schemas.ts`.

- New pages default to `draft: true`.
- A published page (`draft: false`) needs `verifiedDate`.
- A published page that claims an outside authority needs a source URL.
- An official lodge announcement needs a source URL.
- A published event needs a source for its date. An official listing also needs a source URL.
- Demonstration listings exist only as test fixtures in `tests/fixtures/content/`. They set `demonstration: true`, do not claim confirmed volunteers, stay `draft: true`, and are never part of the application content. Authoring templates are in `content-templates/`.
- A published resource needs `externalUrl`.

Do not invent General Laws provisions, citations, page numbers, quorum numbers, or local lodge requirements. Do not publish election candidates, schedules, nominations, open positions, or results. Link to the official document instead of copying it. Read [CONTRIBUTING.md](CONTRIBUTING.md) before adding a page.

## Testing

```bash
npm test
```

Vitest checks publication rules, date formatting, authority labels, the service worker’s network-first strategy, and every content file against its schema. Published pages are rejected if they contain draft language or pinpoint citations that this project does not allow editors to invent.

Firestore security rules and Playwright browser tests need the Firebase Emulator Suite (and Java for Firestore):

```bash
npm run test:rules
npm run test:browser
```

```bash
npm run check
npm run lint
```

`npm run check` is Astro’s TypeScript check. `npm run lint` runs ESLint.

Internal links are checked against the built site:

```bash
npm run build
npm run test:links
```

`npm run test:links` also confirms the independence disclaimer is on the home and About pages, that draft templates did not leak into the build, and that the sitemap and Pagefind index exist.

## Production build

```bash
npm run build
```

This writes the static site to `dist/` and then runs Pagefind so `/search/` can search the built pages. Hashed assets land in `dist/_astro/`. Draft content is not rendered.

## Deployment

Hosting is prepared for classic Firebase Hosting and is not turned on. The site is the static `dist/` directory. Firebase App Hosting is not used. Optional notification delivery is a separate Cloud Run worker, documented in [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). Blaze is approved for that stack. Do not provision or deploy it without approval, and do not send real notifications from a preview.

- `firebase.json` serves `dist/` for Hosting site `fyi-7fa4a`, keeps HTML, the service worker, search index, and calendar files revalidated, and caches hashed `/_astro/` assets.
- Astro’s routes stay as built files. `dist/404.html` is the not-found page. There is no single-page rewrite.
- `.firebaserc` names Firebase project `fyi-7fa4a` (project number `314903008502`).
- The public domain is `https://1907.fyi`.
- GitHub Actions CI checks the site and does not deploy. A second workflow verifies the build, then deploys Hosting with the Firebase CLI after Workload Identity Federation variables are set: preview channels for pull requests into `main`, live deploys for pushes to `main` and manual `workflow_dispatch`. Fork pull requests cannot use deploy credentials. It does not use a permanent service-account JSON key.

The WIF setup scripts and remaining domain steps are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). Do not run the setup scripts or deploy without approval. This repository does not store Firebase credentials.

`npm run icons` rebuilds the PWA PNGs, the 32px favicon, and `og.png` from the approved files in `public/`. It leaves the supplied logos, `favicon.svg`, `favicon.ico`, and `apple-touch-icon.png` alone.

## Further reading

- [CONTRIBUTING.md](CONTRIBUTING.md) — editorial rules and how to add a page
- [ROADMAP.md](ROADMAP.md) — what should happen next
- [AGENTS.md](AGENTS.md) — instructions for automated contributors
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — why the site is built this way
- [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md) — inbox and push delivery, when provisioned
