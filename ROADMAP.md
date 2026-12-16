# Roadmap

The public site is a foundation: navigation, publishing rules, search, and an installable app shell. It does not yet hold verified lodge operations. That is intentional.

Public pages stay readable without signing in. Accounts, Firestore, and `/admin` are later increments. Do not implement them in the current foundation work.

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
- Finish classic Firebase Hosting go-live for project and site `fyi-7fa4a`. Follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): configure Workload Identity Federation, set `GCP_WORKLOAD_IDENTITY_PROVIDER` and `FIREBASE_DEPLOY_SERVICE_ACCOUNT`, then let merges to `main` deploy. Attach `https://1907.fyi` in the Firebase console. Do not store service-account keys in the repository. Preview channels need the Blaze plan.

## Planned increments (not in the current PR)

These arrive as separate pull requests after the foundation is trusted. Each increment should reuse the calendar, volunteer, access, and coordination interfaces already in the repository. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the split between static educational content and dynamic operational data.

### 1. Public site stays open

Browsing, search, educational pages, and published calendar or volunteer listings remain available without authentication. Signing in is only for actions that write operational data or open the administrative portal.

### 2. Firebase Authentication and Firestore

Add Firebase Authentication and Firestore in a dedicated increment. Hosting remains classic Firebase Hosting for the static shell. Do not introduce a separate application server. Do not store service-account keys or member credentials in the repository.

### 3. Role-based authorization

Registered users receive roles. The intended roles are:

| Role | Purpose |
| --- | --- |
| Registered user | Sign up for volunteer opportunities, cancel a commitment, and submit a request for review |
| Organizer | Manage assigned volunteer opportunities, capacity, and hours |
| Editor | Publish and revise operational calendar events, volunteer listings, and announcements that live in Firestore |
| Administrator | Manage roles, moderate the queue, and administer the site through `/admin` |

Map these onto the permission helpers in `src/lib/access.ts` when that increment lands. Until then `persistenceAvailable()` stays false and every visitor is treated as an unauthenticated member.

### 4. Protected administrative portal at `/admin`

Build `/admin` as a separate increment. Unauthenticated visitors are sent away. Only organizers, editors, and administrators see the tools their role allows. The public chrome does not expose admin controls.

### 5. Database-backed operational data

Move calendar events, volunteer opportunities, registrations (sign-ups and cancellations), and time-sensitive announcements into Firestore. Keep confirmed counts and rosters out of git. Demonstration listings stay labeled until real records replace them.

Prepared product surfaces that wait on that store:

- Member-submitted volunteer requests and moderator approval
- Sign-up and cancellation that create a real commitment
- Organizer dashboards backed by live capacity
- Reminders
- Volunteer hour tracking

Sharing a page and downloading ICS files already work because they do not store a commitment. The lodge ICS feed should stay limited to verified dates.

### 6. Source-controlled Markdown for educational and governance content

Verified educational articles, meeting and election explainers, resource descriptions, and site-editorial pages remain Markdown in `src/content/`, reviewed through pull requests. They are not rewritten into Firestore. Operational notices that change often may live in Firestore; lasting governance text stays in git.

## Out of scope until a dedicated increment says otherwise

- Authentication, Firestore, or `/admin` in the foundation pull request
- A Moose membership directory or copying lodge membership rolls
- Comment threads or voting
- Analytics
- Reproducing copyrighted manuals
- Push notifications
