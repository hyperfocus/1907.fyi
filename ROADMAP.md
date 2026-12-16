# Roadmap

The public site is a foundation: navigation, publishing rules, search, and an installable app shell. It does not yet hold verified lodge operations. That is intentional.

**Public browsing stays available without authentication.** Firebase Authentication, Firestore, and the protected administrative portal at `/admin` are later increments. Do not implement them in the current foundation pull request. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the split between static educational content and dynamic operational data.

## Next content, in order

1. Confirm the current General Laws edition and keep the Resource Center link pointed at it.
2. Obtain an official copy of the lodge bylaws and link it. Do not retype them.
3. Publish the meeting-procedure drafts only after each one is checked. Quorum, written New Business, and minutes are the highest value.
4. Publish officer duties and training from official handbooks and required courses, by linking those materials.
5. Add the 2027 election only from a verified notice: offices, eligibility, nominations, voting method, and dates. No estimated dates. No candidate endorsements.
6. Replace demonstration calendar entries with verified dates. Keep the source requirement. Leave the demonstration flag off.
7. Publish real volunteer requests from a lodge notice. Leave `confirmedCount` at the number of people who have actually agreed. Do not invent a roster.

## Product

- Choose a public way for members who do not use GitHub to request a correction, without collecting membership data.
- Review the site with members, including on a phone, and adjust language that is still too abstract.
- Add one-page printable guides after the underlying rules are verified.
- Upgrade Node.js and Astro together when the local and CI environments meet Astro’s newer engine requirement. Astro is pinned to 7.3.8 so the site builds on Node 22.12 through 22.21.
- Finish classic Firebase Hosting go-live for project and site `fyi-7fa4a`. Follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): configure Workload Identity Federation, set `GCP_WORKLOAD_IDENTITY_PROVIDER` and `FIREBASE_DEPLOY_SERVICE_ACCOUNT`, then let merges to `main` deploy. Attach `https://1907.fyi` in the Firebase console. Do not store service-account keys in the repository. Preview channels do not require Blaze by themselves; upgrade only if Hosting quotas are exceeded.

## Planned increments (separate pull requests)

Ship these only after the foundation is trusted, each as its own reviewable pull request. Reuse the calendar, volunteer, access, and coordination interfaces already in the repository. Do not fold Authentication, Firestore, or `/admin` into the current PR.

### 1. Public site stays open

Anyone can read educational pages, search, resource links, and published calendar or volunteer listings without signing in. Authentication is required only for write actions (sign-up, cancellation, request submission) and for the administrative portal.

### 2. Firebase Authentication and Firestore

Add Firebase Authentication and Firestore in a dedicated increment. The browser remains the client. Classic Firebase Hosting continues to serve the static shell. Do not introduce a separate application server. Do not store service-account keys or member credentials in the repository. Authentication is not a Moose International membership directory and must not copy lodge membership rolls.

### 3. Role-based authorization

Registered accounts receive one of these roles:

| Role | Purpose |
| --- | --- |
| Registered user | Sign up for volunteer opportunities, cancel a commitment, and submit a request for review |
| Organizer | Manage assigned volunteer opportunities, capacity, and hours |
| Editor | Publish and revise operational calendar events, volunteer listings, and announcements stored in Firestore |
| Administrator | Manage roles, moderate the queue, and administer the site through `/admin` |

Map these onto the permission helpers in `src/lib/access.ts` when that increment lands (today’s labels are `member`, `volunteer-organizer`, `event-publisher`, and `administrator`). UI components should keep asking those helpers instead of hard-coding role names. Until then `persistenceAvailable()` stays false and every visitor is treated as an unauthenticated member.

### 4. Protected administrative portal at `/admin`

Build `/admin` as a separate increment. Unauthenticated visitors are refused. Only organizers, editors, and administrators see the tools their role allows. Public navigation and the installable app shell do not treat `/admin` as a primary destination.

### 5. Database-backed operational data

Move these into Firestore (not git):

- Calendar events
- Volunteer opportunities
- Registrations (sign-ups and cancellations)
- Time-sensitive announcements

Confirmed counts and rosters stay out of the repository. Demonstration listings remain labeled until real records replace them.

Surfaces that wait on that store:

- Member-submitted volunteer requests and moderator approval
- Sign-up and cancellation that create a real commitment
- Organizer dashboards backed by live capacity
- Reminders
- Volunteer hour tracking

Sharing a page and downloading ICS files already work because they do not store a commitment. The lodge ICS feed should stay limited to verified dates.

### 6. Source-controlled Markdown for educational and governance content

Verified educational articles, meeting and election explainers, resource descriptions, and site-editorial pages remain Markdown in `src/content/`, validated by `src/lib/schemas.ts`, and reviewed through pull requests. They are not rewritten into Firestore. Operational notices that change often may live in Firestore; lasting governance text stays in git.

## Design constraints for those increments

- Keep the two content planes separate: Markdown for verified educational and governance text; Firestore for operational coordination.
- Feed reusable UI (calendar board, volunteer cards, forms, permission checks) through plain TypeScript shapes in `src/lib/calendar.ts`, `src/lib/coordination.ts`, and `src/lib/access.ts`. A Firestore adapter should fill those shapes without redesigning the pages.
- Educational routes continue to use Astro content collections. Operational list views should eventually read the same `Schedulable` / coordination interfaces whether the row came from Markdown (today) or Firestore (later).

## Out of scope until a dedicated increment says otherwise

- Authentication, Firestore, or `/admin` in the foundation pull request
- A Moose membership directory or copying lodge membership rolls
- Comment threads or voting
- Analytics
- Reproducing copyrighted manuals
- Push notifications
