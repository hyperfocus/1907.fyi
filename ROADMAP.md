# Roadmap

The public site is a foundation: navigation, publishing rules, search, and an installable app shell. Member authentication, Firestore profiles, protected `/admin`, Firestore-backed calendar event management, Firestore-backed volunteer opportunities with member registration, administrator-managed Firestore announcements, and administrator website-account role management are in place.

**Public browsing stays available without authentication.** Sign-in is required only for write actions and for `/admin`.

## Next content, in order

1. Confirm the current General Laws edition and keep the Resource Center link pointed at it.
2. Obtain an official copy of the lodge bylaws and link it. Do not retype them.
3. Publish officer duties and training from official handbooks and required courses, by linking those materials.
4. Keep the permanent election editorial policy: no candidate information, campaign materials, nominations, election schedules, open positions, or election results on this site. Direct members to the lodge for official election information. Learning Center pages may explain governing communication rules only.
5. Replace demonstration calendar entries with verified dates published through `/admin/calendar/`. Keep the source requirement. Leave the demonstration flag off. Do not seed production from this repository. Do not add election milestones to the calendar.
6. Publish real volunteer opportunities through `/admin/volunteers/`. Leave `confirmedCount` at the number of people who have actually agreed. Do not invent a roster. Do not seed production from this repository.

## Product

- Choose a public way for members who do not use GitHub to request a correction, without collecting membership data.
- Review the site with members, including on a phone, and adjust language that is still too abstract.
- Add one-page printable guides after the underlying rules are verified.
- Upgrade Node.js and Astro together when the local and CI environments meet Astro’s newer engine requirement. Astro is pinned to 7.3.8 so the site builds on Node 22.12 through 22.21.
- Finish classic Firebase Hosting go-live for project and site `fyi-7fa4a`. Follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): configure Workload Identity Federation, enable Auth and Firestore, grant least-privilege Firestore deploy roles after approval, set public web config build secrets, then let merges to `main` deploy. Attach `https://1907.fyi` in the Firebase console. Do not store service-account keys in the repository. Blaze is approved for the notification services in [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). Hosting may keep its existing deploy path. Scott still approves provisioning.

## Planned increments

### Done in the member-experience foundation

1. **Public site stays open** — educational pages, search, resources, and published listings remain readable while signed out.
2. **Firebase Authentication and Firestore foundation** — Google sign-in, persistent sessions, version-controlled rules and indexes, minimal `users/{uid}` profiles. Classic Firebase Hosting still serves the static shell.
3. **Role-based authorization** — roles map through `src/lib/access.ts` (`member`, `volunteer-organizer`, `event-publisher`, `administrator`). New accounts are members only. Elevation is bootstrap/admin only, never self-service.
4. **Protected `/admin`** — role-aware navigation. Calendar, volunteer, announcement, and website-account role management are live. Administrator elevation remains bootstrap-only. Unauthenticated visitors are refused in the UI; data access is refused by security rules.
5. **PWA install banner** — branded, dismissible; native Android prompt and iOS instructions; suppressed when already installed.
6. **Calendar and event management** — Firestore `calendarEvents` and append-only `calendarEventAudits`; public calendar merges live published/cancelled events with labeled demonstration Markdown; `/admin/calendar/` create/edit/preview/publish/cancel/archive with America/New_York recurrence; separate production Firestore deploy job; emulator rule and browser coverage.
7. **Volunteer management and member registration** — Firestore `volunteerOpportunities`, per-user `registrations/{uid}`, private metadata, and append-only `volunteerAudits`; public board and shareable detail URLs; authenticated sign-up/cancel with atomic capacity; organizer dashboard and private rosters; calendar merge of published opportunities; demonstration Markdown stays labeled and never writes commitments. Hours, waitlists, and recurring per-occurrence registration remain deferred.
8. **Operational announcements** — Firestore `announcements`, private metadata, and append-only `announcementAudits`; `/admin/announcements/` for administrators only, with preview, scheduling, pinning, publish/unpublish/archive, and an election-content warning; live notices merge into `/updates/` by category and pinned notices appear on the homepage. Visibility is decided at read time from `publishAt`/`expiresAt`. The notification scheduler does not rewrite announcement status (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
9. **My 1907 personal dashboard** — `/account/` shows a signed-in dashboard with commitments, upcoming events, pinned updates, role-aware quick actions, and private `users/{uid}/savedItems` bookmarks for articles, events, opportunities, and announcements. Public browsing and Google sign-in remain available without requiring authentication to read the site.
10. **Notifications** — Optional inbox reminders and browser push. Members set preferences, quiet hours, and push opt-in on My 1907. A Cloud Run reconciler creates `reminderWork` from registrations and saved calendar items; clients cannot create jobs. Cloud Scheduler in `us-central1` ticks the worker. FCM reuses `public/sw.js` at `CACHE_VERSION` v4. Election-pattern copy is suppressed. Blaze is active; Firestore is nam5. Provisioning and production deploy stay behind Scott’s approval and the gates in [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). Preview must not deploy this stack or send real notifications.

### Done in the organization plan

1. **Phase A: educational organization model** — the eleven standing committee profiles, the committee directory, and the organization chart, all source-controlled and cited. See [docs/ORGANIZATION.md](docs/ORGANIZATION.md).
2. **Phase B4: operational data foundation** — explicitly authorized private Firestore collections for officer and group positions, assignments with historical terms, explicitly verified vacancies, standing committee configuration, proposed and recognized local committees, member-led initiatives, recruitment configuration, target-scoped evidence locators, the Trustee structure, capability-scoped group grants, version-stamped verification and publication approval, and append-only audits. Rules, indexes, a transactional adapter and emulator tests only. Writes and delegated reads stay off until Scott sets `organizationSettings/control` with the Admin SDK and a build sets `PUBLIC_ORGANIZATION_OPERATIONS=true`. No public data, no production records.
3. **Phase B5a: organization administration (groups + Trustee settings)** — private `/admin/organization/` overview, group list/detail, standing overlays (all eleven definitions visible without records), local/special/member-initiative configuration, evidence locators with reserved ids, and administrator-only Trustee settings. Scoped grants are a narrow organization-path exception (not a role promotion). `PUBLIC_ORGANIZATION_OPERATIONS` and `organizationSettings/control.enabled` stay default-off / fail-closed. Preview may show disabled controls; mutations are emulator-only. See [docs/ORGANIZATION.md](docs/ORGANIZATION.md#phase-b5a-organization-administration).

### Member-first priorities

Phase A, B4, and B5a are complete. The remaining work is sequenced around what members use first. Each item needs its own approval and pull request, and each keeps the architecture, security, privacy, and editorial decisions above and in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

1. **Volunteer hours guide and official reporting link** — a source-checked Learning Center guide at `/learn/volunteer-hours/` and one shared **Log Volunteer Hours** action that opens Moose International’s Volunteer Time page in a new tab, with a My Membership Record fallback. The destinations live only in `src/lib/volunteer-hours.ts` and render only through `VolunteerHoursAction.astro`. Shown on the volunteer board, live opportunity detail, My commitments, My 1907, the Learning Center, the Heart of the Community committee page, and the homepage quick links. No new data, collections, services, or notification channels.
2. **Committee startup guidance and reusable templates** — separate pull request.
3. **Committee participation and private expressions of interest** (formerly C8).
4. **Group-scoped coordinator functionality** — coordinators act only for their own groups, through the scoped grants from B4/B5a.
5. **Volunteer opportunities, task assignments, and recurring shifts** — including waitlists and per-occurrence capacity.
6. **Opt-in Volunteer Skills Registry and matching** — members choose to share skills; nothing is inferred or public.
7. **Actual attendance and volunteer service records** (formerly D9) — see [Future volunteer hours features](#future-volunteer-hours-features).
8. **Incremental committee operational tools and reporting enhancements.**

### Deferred organization backlog

These remain documented requirements, but their full implementation is not a prerequisite for basic committee and volunteer participation. Pull pieces forward only when a priority above needs them, with approval:

- B5b positions, assignments, vacancies, and history screens
- B5c grant editor and audit browser
- B6 approved public summaries and verified account linking
- C7 group links on events, opportunities, and announcements

Assignments never become a membership directory, and website grants never imply lodge authority. Do not mark Phase B5 overall complete until B5b and B5c ship.

### Future volunteer hours features

Roadmap only. None of this is built. Each piece depends on priority 7 (service records) and, for coordinator views, priority 4 (group-scoped coordinators).

**Service records**

- Fields: lodge name and number, date, activity, actual hours, a suggested activity type (Lodge Volunteer Activity or Moose-initiated Heart of the Community Activity), and a description the member can copy into My Membership Record.
- Each record says whether hours are member-reported or coordinator-confirmed.
- A registration or a scheduled shift length is never treated as actual hours.
- Data model: extends the per-user registration path or adds an owner-private record under `users/{uid}`, decided in that increment. No new collection is created before approval.
- Acceptance: actual hours are entered, not derived; suggested type is labeled as a suggestion; owner and authorized coordinators only.

**Personal reporting status**

- Status per record: pending, marked as submitted, or not applicable, set by an **I’ve Logged My Hours** action.
- Always labeled self-reported. It is never Moose International confirmation.
- Acceptance: the member can change it at any time; no one else can set it for them.

**Reminders**

- Reuse `services/notifications`, `reminderWork`, preferences, quiet hours, and push opt-in from [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). No new channel.
- Kinds: after an activity, for records still pending, and before a fiscal-quarter report deadline.
- Deadlines must be verified against a current official source before any deadline reminder ships. Individual members have no published deadline today.
- Acceptance: one reminder per record and kind, a cap per period, honored opt-out, and no reminder for records marked submitted or not applicable.

**Coordinator aggregate views**

- For a coordinator’s own groups only: participating volunteers, locally recorded hours, outstanding reminders, and self-reported completion.
- Local records are kept visibly separate from any official Moose International status.
- Acceptance: enforced in security rules, aggregated where an individual is not needed, no export, no public view.

### Integration boundaries

1907.fyi links to Moose International; it does not integrate with it. It must never:

- collect Moose International credentials
- automate external authentication
- scrape authenticated Moose International records
- submit hours on a member’s behalf
- claim locally recorded hours were officially submitted or accepted
- imply official integration, sponsorship, or endorsement

### Still ahead

#### Database-backed operational data

Operational records live in Firestore, not git. Do not seed production announcements from this repository.

Confirmed counts and rosters stay out of the repository. Demonstration listings remain labeled until real records replace them.

Surfaces that wait on later increments:

- Member-submitted volunteer requests and moderator approval
- Attendance tracking and volunteer service records (member-first priority 7)
- Waitlists and recurring volunteer shifts with independent capacity (member-first priority 5)
Sharing a page and downloading ICS files already work because they do not store a commitment. The lodge ICS feed should stay limited to verified dates. Facebook integration stays out until a dedicated increment.

#### Source-controlled Markdown for educational and governance content

Verified educational articles, meeting explainers, resource descriptions, and site-editorial pages remain Markdown in `src/content/`, validated by `src/lib/schemas.ts`, and reviewed through pull requests. They are not rewritten into Firestore. Operational notices that change often may live in Firestore; lasting governance text stays in git. There is no Elections section; election-communication education lives in the Learning Center under the permanent election editorial policy.

## Design constraints

- Keep the two content planes separate: Markdown for verified educational and governance text; Firestore for operational coordination.
- Feed reusable UI through plain TypeScript shapes in `src/lib/calendar.ts`, `src/lib/events/`, `src/lib/volunteers/`, `src/lib/announcements/`, `src/lib/coordination.ts`, and `src/lib/access.ts`.
- Enforce authorization in Firestore security rules, not merely by hiding controls.
- Do not cache `/account/`, `/admin/`, credentials, or private records through the service worker.
- No permanent service-account key files. Prefer Application Default Credentials or Workload Identity Federation.
- Blaze is approved for the documented notification services (FCM, Cloud Run, Cloud Scheduler, Firestore, Artifact Registry). Do not enable other paid products. Hosting may keep its existing path.
- Enable calendar, volunteer, announcement, and organization persistence independently of each other.

## Out of scope until a dedicated increment says otherwise

- A Moose membership directory or copying lodge membership rolls
- Comment threads or voting
- Analytics
- Reproducing copyrighted manuals
- Self-service privilege elevation
- Facebook event integration
- Seeding production calendar events, volunteer opportunities, announcements, or organization records from the repository
- Public rosters, organization position/assignment/vacancy screens, grant editors, interest forms, and inferred appointments or vacancies (until their member-first priority or deferred backlog item is approved)
- Recording, submitting, or confirming hours with Moose International (see [Integration boundaries](#integration-boundaries))
- Scheduled jobs that rewrite announcement status (visibility stays a read-time check; the notification scheduler does not publish or expire announcements)
