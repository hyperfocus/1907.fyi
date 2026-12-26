# Contributing to 1907.fyi

1907.fyi is an independent educational and community resource created for members of Lacey Moose Lodge #1907. It is not an official website of Lacey Moose Lodge or Moose International and is not affiliated with or endorsed by either organization.

Write for a member who may be reading on a phone, in a hurry, and new to the vocabulary. Plain sentences. Short sections. Large type is already handled by the layout.

## Editorial rules

These are requirements, not preferences.

1. Do not fabricate General Laws provisions, citations, page numbers, quorum numbers, or local lodge requirements.
2. Keep unverified pages in `draft: true`. Drafts are visible in `npm run dev` and are left out of production builds, search, and the sitemap.
3. Do not publish confidential lodge records, executive session minutes, personal member information, unverified allegations, or candidate endorsements.
4. **Permanent election editorial policy.** Do not publish candidate information, campaign materials, nominations, election schedules, open positions, or election results—on articles, calendars, announcements, notifications, or social previews. Do not add an Elections navigation section or election placeholder routes. Neutral educational summaries of governing communication rules belong in the Learning Center. Use `electionEditorialPolicy` in `src/lib/site.ts` when the neutrality statement is needed. Members should consult the lodge for official election information.
5. Do not copy the General Laws, officer handbooks, or Robert’s Rules into the repository. Link to the official source.
6. Label official lodge announcements with `origin: lodge-official` and give them a source URL. Everything else written here is independent.
7. Separate these kinds of statements, using `authority` and `authorityNotes`:
   - Moose International requirements
   - Parliamentary procedure
   - New Jersey law
   - Recommendations
   - Requirements that depend on lodge bylaws
   - Explanations of this website (`site-editorial`)
8. Set `verifiedDate` when you change `draft` to `false`. Use `YYYY-MM-DD`.
9. Do not add Moose International logos or trademarks as the site’s brand. Use the pine-and-river logos in `public/brand/`. Do not redraw them.
10. Do not add sample calendar or volunteer listings to `src/content/`. Demonstration records exist only as test fixtures in `tests/fixtures/content/`, with `demonstration: true`, `draft: true` and `confirmedCount` 0. Do not mark a demonstration filled or completed.
11. Do not put a personal email address or phone number in a volunteer listing. Use `contactVisibility` so organizer-only notes stay off the public page.

If two official documents conflict, say so and link both. Do not pick a winner the documents do not pick.

### Useful information, not a research backlog

1907.fyi publishes useful information, not its internal research backlog. Clearly distinguish facts, requirements, guidance and proposals without unnecessary disclaimers.

- Lead with what the member needs: the established answer, then an actionable next step, such as which officer to ask.
- When a local fact is not yet available, say so once and briefly, and give the next step. Do not publish lists of unanswered questions or phrases such as “this site has not verified” or “awaiting confirmation.”
- Describe a proposal, such as the proposed Kitchen Committee, constructively: what it aims to do and how it could be established. Label it **Proposed initiative** in the committee guides. Never present it as approved, and never name a chair or members it does not have.
- Communicate established local information directly, without unnecessary personal attribution. Write “Lacey Moose Lodge #1907 has three Trustees,” not “according to Scott.”
- Present actual local initiatives as such, not as hypothetical examples. Keep website capabilities, such as the volunteer board or skills profile, distinct from lodge authorization.
- Do not repeatedly request information already supplied or revisit accurate content without a meaningful reason. Check the established context in the follow-up file before identifying a gap.
- Not every established fact requires publication. Some information provides context for editorial and engineering decisions.
- Keep meaningful safety, privacy, legal, authorization, reporting and demonstration limits. Keep citations, neutrality and independence.
- Track missing local information in [docs/editorial/Local-information-follow-up.md](docs/editorial/Local-information-follow-up.md), not on the public site.

## Pre-launch and post-launch workflow

The project uses two editorial modes. **Scott will explicitly declare when the website transitions to the post-launch workflow.** Until that declaration, follow the pre-launch rules.

### Pre-launch

- Clear `draft` only on complete pages whose citations, authority labels, and source qualifications have been verified.
- Leave incomplete placeholders, stub templates, and unverified material in `draft: true`.
- Do not invent missing facts to make a page “ready” for launch.

### Post-launch

- Starts only after Scott’s explicit declaration.
- New and revised pages remain drafts until sources are checked; then set `draft: false` and `verifiedDate`.
- The permanent election editorial policy remains in force after launch; launch is not clearance to publish election materials.
- Never publish incomplete placeholders or unverified content.

## Add an article

1. Copy `content-templates/article.md` into `src/content/articles/your-slug.md`.
2. Set `section` to `learning`, `meetings`, `get-involved`, or `about`.
3. Keep `draft: true` until the sources have been opened and checked.
4. Run `npm run dev` and read the page at the section URL, for example `/meetings/your-slug/`.
5. When it is ready under the current editorial mode (pre-launch or post-launch), set `draft: false` and `verifiedDate`, then run `npm test` and `npm run build`.

The same pattern applies to:

- `src/content/announcements/` for member updates
- `src/content/events/` for the calendar. Categories are `official`, `social`, `volunteer`, and `committee`.
- `src/content/volunteers/` for requests for help. They appear on the calendar automatically. Copy `content-templates/volunteers/volunteer-opportunity.md`. Live volunteer requests are posted by organizers through Firestore, not committed to git. Event and announcement templates are in `content-templates/events/` and `content-templates/announcements/`.
- `src/content/resources/` for official links (`externalUrl` is required once published)

Dates in front matter are calendar dates, not timestamps. Quote them: `"2026-12-16"`.

### Website accounts and roles (administrators)

`/admin/users/` reviews website accounts and assigns `member`, `volunteer-organizer`, or `event-publisher`. It does not verify Moose membership. Administrator elevation stays on `scripts/bootstrap-admin.mjs`. Do not invent a public member directory, bulk export, or self-serve promotion.

### My 1907 (member dashboard)

`/account/` is the personal My 1907 dashboard for signed-in members. Bookmarks live in `users/{uid}/savedItems` and must stay owner-private. Do not cache dashboard data in the service worker. Do not treat the first page of registrations (ordered by `updatedAt`) as a complete chronological schedule—disclose partial results and link to `/volunteer/mine/`.

### Notifications

Optional inbox reminders and browser push are processed by `services/notifications` on Cloud Run. Browser clients cannot create `reminderWork`. Preview and pull-request workflows must not deploy that service or send real notifications. Election-pattern notice text is suppressed. Quiet hours use Eastern Time. See [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). Do not run `scripts/setup-notifications-wif.ps1` or deploy Cloud Run without Scott’s approval. Blaze is approved for that documented stack only.

### Live announcements (administrators)

Short-lived operational notices are managed in Firestore at `/admin/announcements/` by administrators only. They are not Markdown files and are not reviewed through pull requests, so the same rules apply at the form:

- Save as a draft first. Publish only after the notice is verified and has a `verifiedDate`. An official lodge announcement needs an `https` source URL.
- No election content. The form shows the election editorial policy and warns on likely election wording; do not publish past that warning.
- Leave “Publish at” blank to publish immediately, or set a future time (America/New_York) to schedule. Leave “Expires at” blank for no expiration. Announcement visibility is still decided when someone reads the notice. The notification scheduler does not publish, unpublish, or rewrite announcement status. A notice can take a few seconds to show up in lists and leaves lists about a minute before it expires.
- Unpublish or archive instead of deleting. Every change is recorded in an append-only audit.
- Lasting member updates still belong in `src/content/announcements/`.

`related` is a list of slugs in the same folder. A related draft is stored in the file but is not linked on the public site.

## Rotate the homepage Spotlight

Choose up to three published guides. In the article front matter, set `featured: true` and record the editorial selection date in `featuredOn` (YYYY-MM-DD). Use `spotlightLabel` only when a shorter link helps readers. The article title is the default.

One of the three may be a reviewed website update from `src/content/announcements/` that has a `verifiedDate`. It uses the same three fields, keeps its `/updates/` URL, and is listed after guides selected on the same date. Featuring it sends no notification. While the board roles guide and the neutral election communication guide are current, they keep the other two places.

When a guide or update leaves the homepage, change `featured` to `previous`. Keep its date and link label so readers can find it under **More → Updates → Previously featured**. Leave unknown historical dates blank. A guide with `featured: false` appears in neither list. Keep the guide at its original URL.

For a time-limited notice, use **Admin → Announcements**. Pin it for the homepage, then unpin to keep the published notice in Updates until it expires. Pinning may notify subscribers. The existing neutral election communication guide stays in the Learning Center. Link to that guide directly and keep election material out of announcements and notifications.

## Pull requests

- Create a feature branch from the latest `main`. Do not use the old `develop` workflow.
- Keep one active implementation pull request at a time unless Scott authorizes otherwise.
- Open the pull request into `main`. Set the title and description when you create it.
- After that, report later progress and validation results in pull request comments. Do not routinely edit the pull request title or description.
- If `main` changes, update the feature branch so it includes what has landed.
- Preserve the security, publication and deployment safeguards in [AGENTS.md](AGENTS.md).
- Scott retains final merge and deployment approval.

## Educational diagrams

Editable flowchart definitions live in `src/lib/diagrams/mermaid/`. After changing a definition, run `npm run diagrams` to regenerate the committed SVGs in `src/generated/diagrams/`. The renderer is a pinned development dependency. Do not load Mermaid in the browser or from a CDN.

## Checks before you open a pull request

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

`npm run test:rules` and `npm run test:browser` need Java for the Firestore emulator. Browser tests also need Playwright Chromium (`npx playwright install chromium`).

GitHub Actions is the authoritative regression for each update of a pull request into `main`. That run's build is the one the preview shows and the one production deploys after the merge, without rebuilding. If `main` changes after verification, update the feature branch before merging. Otherwise production refuses the stale build. Pull request verification always runs the static checks, builds and link validation. Rules, browser, notification and MCP suites run when the changed files can affect them, and full regression runs for security-sensitive or unclassified changes. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#change-based-validation). To request a full regression, use **Actions → Full validation**. If a job fails, investigate that job immediately rather than waiting for unrelated jobs.

## Service worker

Document requests use the network first so members who are online do not keep an old governance page. Do not switch HTML to cache-first. If you change caching behavior, bump `CACHE_VERSION` in `public/sw.js` and explain the change in `docs/ARCHITECTURE.md`.
