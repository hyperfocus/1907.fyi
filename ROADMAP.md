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

### Member-first implementation sequence

Status verified against `main` on December 20, 2026: Phase A merged in PR #21, Phase B4 in PR #22, and Phase B5a in PR #24 (`2019803`). B5 as a whole is not complete; B5b and B5c are deferred below. This sequence, approved by Scott on December 20, 2026, replaces the implementation order in the December 18 remaining-work handoff. That handoff remains the reference for the architectural, editorial, governance, security, privacy, and engineering constraints and for the full requirements of deferred work. This file is the single authoritative implementation roadmap; do not keep competing roadmap documents in the repository.

Each milestone is a product outcome, not necessarily one pull request. Deliver the smallest usable vertical slice at a time, and prioritize visible member value over comprehensive administrative tooling. Reuse what exists: the committee pages and B5a group records, calendar, announcements, volunteer opportunities and registrations, My 1907, website roles, scoped grants, and the notification worker. Do not build a second registration system, calendar, role system, CMS, or member directory. A website account or a coordinator grant never establishes Moose membership, lodge office, committee appointment, or authority. Organization operations stay fail-closed, and public browsing stays available without sign-in.

| Order | Slice | Status |
| --- | --- | --- |
| 1 | 4A(i) Volunteer hours guide and official reporting link | Draft PR #25, awaiting review |
| 2 | 4A(ii) Committee Startup Toolkit | Next; needs scope approval |
| 3 | 1A Committee page association and private interest | Not started |
| 4 | 1B Group-scoped coordinator work queue | Not started |
| 5 | 2A Group-linked opportunities with task and role capacity | Not started |
| 6 | 2B Recurring per-occurrence signup | Not started |
| 7 | 3A Opt-in skills profile and contact preferences | Not started |
| 8 | 3B Authorized skills search and private invitations | Not started |
| 9 | 4B Attendance and actual volunteer hours | Not started |
| 10 | Incremental committee tools and reporting enhancements | As needs arise |

Milestone 4A (educational toolkit and official reporting link) runs first because the member-first plan allows an approved standalone slice of it to move earlier. Milestone numbers below follow that plan.

#### 4A(i). Volunteer hours guide and official reporting link

A source-checked Learning Center guide at `/learn/volunteer-hours/` and one shared **Log Volunteer Hours** action that opens Moose International’s Volunteer Time page (`https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx`) in a new tab, with a My Membership Record fallback. The destinations live only in `src/lib/volunteer-hours.ts` and render only through `VolunteerHoursAction.astro`. Shown on the volunteer board, live opportunity detail, My commitments, My 1907, the Learning Center, the Heart of the Community committee page, and the homepage quick links. Demonstration listings do not show it. No new data, collections, services, or notification channels. Recheck the portal address and the guide’s sources before each re-verification.

#### 4A(ii). Committee Startup Toolkit

Next pull request after PR #25 is accepted. It is educational and static: no new data, collections, services, roles, or notification channels.

**Coverage of all eleven standing committees.** Startup and chair guidance applies to each of the eleven standing committees defined in Phase A. It links to each existing committee profile instead of duplicating it, and it uses only the source-verified definitions, citations, and authority labels already in `src/content/committees/`. It also explains how a proposed local committee or member-led initiative differs from a standing committee, without implying recognition.

**Committee authority and approval decision guide.** A source-checked guide to what a committee may decide or do on its own, what needs the chair, the Board of Officers, or a vote of the lodge, and where the answer depends on lodge bylaws. Every statement is labeled General Laws, handbook guidance, local bylaws, parliamentary practice, or recommendation, using `src/lib/authority.ts`, with section and page citations. Where a source is silent, the guide says to confirm with the lodge rather than inventing a rule. Neither the guide nor any template treats a website action as lodge approval.

**Eleven reusable templates.** Each is editable, printable, and usable offline:

1. Committee startup checklist
2. Committee purpose and goals worksheet
3. Meeting agenda
4. Meeting notes summary (non-confidential)
5. Action-item tracker
6. Project plan and checklist
7. Event planning checklist
8. Volunteer needs and sign-up sheet (offline)
9. Committee report to the general membership meeting
10. Written New Business template
11. Chair transition and handoff checklist

- **Editable:** members can copy or download each template as a plain document they can fill in. No account is needed.
- **Printable:** each template has a clean print layout through the existing print styles.
- **Offline:** each is usable without a connection once downloaded or printed. Any service-worker change follows the existing network-first HTML rule and never caches `/account/` or `/admin/`.
- Templates hold no names, member data, or lodge records. Each carries its authority labels and the independence disclaimer.
- The Written New Business template follows the existing Written New Business guidance at `/meetings/written-new-business/`. It is never forwarded automatically and creates no submission.
- The meeting notes summary is for non-confidential committee notes only. It is not official minutes and must never hold executive-session, Application Review, or Financial Review material.
- The volunteer needs sheet is for paper use. Live opportunities and sign-ups stay in the existing volunteer system, and a paper sheet is never treated as a registration or as hours.

**Acceptance:**
- A fictional committee coordinator can pick any of the eleven standing committees, follow the startup checklist, use the decision guide to see what needs approval, and prepare an agenda, action items, and a report from the templates.
- Every template prints cleanly on paper and on a phone, and works after it is downloaded and the device is offline.
- All guidance is source-checked or labeled a recommendation. Drafts stay unpublished until verified.
- Nothing claims lodge approval or stores confidential material.

#### 1. Committee participation and coordination

**Member outcome:** browse committees and initiatives, understand what they do, express interest privately, and see related activities and updates.
**Coordinator outcome:** manage the practical work of the group they are authorized to support, without administrator access to the rest of the site.

- **1A.** Associate committee pages with B5a group records and related published events, opportunities, and announcements through existing channels and approvals (this absorbs C7). Keep the static, source-verified definitions. Never expose private organization records or identifiers to public clients; use a minimal approved display or the static fallback. Add a private expression-of-interest flow: sign in, choose the group and how to help, submit, see confirmation and status, and withdraw from My 1907 (this absorbs C8). Interest is not appointment, official membership, or a volunteer commitment. Chair eligibility and formal recognition stay separate.
- **1B.** A minimal group-scoped coordinator work queue, using existing access and grant mechanisms with deliberate narrow extensions. A minimal way for an administrator to designate or revoke a website coordinator is in scope; the full grant editor, audit browser, and appointment and vacancy screens are not prerequisites. An administrator-only workflow is acceptable first if coordinator access follows promptly. No automatic role promotion, public member list, or broad read of account profiles.
- A member-led initiative is not automatically lodge-approved. No forum, chat system, or project-management product.
- Acceptance: a fictional Kitchen or Technology group has a published description and related existing content. A signed-in account can express interest and later withdraw. Only an authorized coordinator for that group can review it; unrelated coordinators and anonymous visitors cannot. Verify signed-out browsing, empty states, mobile use, revoked access, and no production writes.

#### 2. Practical volunteer opportunities and recurring shifts

**Member outcome:** see what help is needed, choose a specific shift, sign up or cancel, and see commitments in My 1907.
**Coordinator outcome:** schedule recurring work, set practical roles and capacity, and see whether a shift is staffed.

- **2A.** Extend existing opportunities and registrations with a group association, internal lodge versus external community service, and simple role or task labels (for example kitchen cook, prep, cleanup) with capacity. Show dates, time, tasks, number needed, prerequisites, accessibility, supplies, and contact or instructions.
- **2B.** Individually registerable recurring occurrences, only as needed, reusing calendar recurrence, Eastern time, and stable occurrence identity. No separate scheduling engine if the existing architecture can support it. Waitlists stay deferred unless a slice needs them.
- Preserve consent, cancellation, and atomic capacity. Registration is never proof of attendance. Never infer commitments or count an invitation as a registration. Rosters stay private to the authorized organizer or scoped coordinator.
- Acceptance: a fictional kitchen coordinator posts Friday shifts for two cooks and three helpers; members register for individual tasks, cancel, and see their own commitments; the coordinator sees coverage, not a public roster. Test concurrent last-slot signup, a cancelled occurrence, unrelated-coordinator access, existing unlinked opportunities, and calendar duplication.

#### 3. Opt-in volunteer skills and matching

**Member outcome:** offer skills and time for lodge work, external community service, both, or neither, and control whether and how coordinators make contact.
**Coordinator outcome:** for a specific opportunity, find people who offered suitable help and invite them to register.

- **3A.** A small editable skills catalog (kitchen, setup and cleanup, maintenance, carpentry, plumbing, electrical, HVAC, grounds, technology, administrative, event support). Member-selected skills, experience, broad availability, one-time or recurring preference, and optional self-reported qualifications. Self-reported credentials are never shown as verified or as permission to perform regulated work; no credential uploads. Private per-account preferences, separate from Google sign-in identity and registration snapshots, with opt-in contact scope, optional contact email or phone, preferred channel, explicit invitation consent, and edit, pause, and withdraw.
- **3B.** Matching only over active opt-in profiles within authorized work and scope, through bounded rules-enforced queries or a minimal controlled view. Never download unauthorized profiles and filter them in the browser. Account-visible invitations direct people to the existing signup flow. No automatic registration, no new SMS or email service, no unapproved push, no disclosure without specific consent, no public searchable directory, no blanket coordinator access, no bulk export.
- Acceptance: a fictional volunteer offers kitchen experience and Friday evenings; the scoped coordinator finds and invites them; they accept by registering or decline. Pause, withdraw, and revocation stop new matching and contact. Members who never join the registry can still sign up.

#### 4B. Attendance and actual volunteer hours

**Member and coordinator outcome:** record work actually performed and know how to report it to Moose International.

- Occurrence-based attendance and actual time, using existing opportunities where there is one. Scheduled time and signups stay separate from attendance and actual time.
- **Unscheduled lodge work is supported.** A record does not require an event, opportunity, or registration. A member can record actual time for work done without a prior signup, such as mowing, a repair, or helping in the kitchen on short notice. An authorized coordinator for the group can record or confirm it for that member. See [Future volunteer hours features](#future-volunteer-hours-features).
- Each record distinguishes member-reported from coordinator-confirmed time and corrections, internal from external work, and independent from authorized reportable activity.
- No double counting, automatic reporting, donation valuations, payment handling, or individual public recognition without separate consent.
- Acceptance: after a completed shift, a fictional coordinator records actual hours. A member records hours for unscheduled lodge work with no registration. The participant reviews their own service record and reaches the official reporting link. Nothing claims official filing or recognition.

#### Incremental committee tools: private chair workspace

Future and incremental, after 1B (group-scoped coordinators). Each capability needs its own scope approval and builds on the 4A(ii) templates; none is a prerequisite for basic participation.

- **Scope:** a private workspace for a chair or authorized coordinator of one group only, using the scoped grants from B4/B5a and 1B. Access is enforced in security rules. There is no administrator-wide default view beyond existing administrator rights, and no access for unrelated coordinators or the public.
- **Candidate capabilities, delivered one at a time as real needs arise:** saved drafts of agendas built from the templates; an action-item list with owners chosen from people who expressed interest or registered; project checklists; non-confidential meeting-note summaries; links to the group’s published events, opportunities, and announcements; and a coverage view of the group’s volunteer shifts (from milestone 2).
- **Never stored:** confidential Application Review or Financial Review records, executive-session material, official minutes, personal member data beyond what the member already shared with the group, membership rolls, or financial records.
- **No authority:** workspace content is never lodge approval or an official record, and nothing in it is forwarded automatically to the Board or the lodge. Chair eligibility, appointment, and recognition stay outside the site.
- **No export or public view:** no bulk export, no public roster, and no member directory.
- **Acceptance per capability:** only the scoped chair or coordinator can read and write it; revoking access removes it immediately; the fictional emulator scenario passes; no production writes during development.

#### MVP acceptance scenario

A proposed Kitchen Committee is configured using the existing foundation. A member finds its page, expresses interest, and sees a Friday shift. An administrator authorizes a website coordinator for that group only. The coordinator posts roles and slots, reviews private interest, finds opt-in volunteers, invites them, and sees actual registrations. Members cancel and see their own commitments. After the shift, the coordinator records actual time if enabled. The group never gains official recognition, appointment authority, or a public roster merely by using the site. A Community Volunteer initiative uses the same opportunity flow for external service without being portrayed as an officially recognized committee and without the internal skill-contact scope. This is a fictional target experience, not a production fixture or a statement about the actual lodge.

### Deferred backlog

Retained, not implemented automatically, and not a prerequisite for basic committee and volunteer participation. Pull a piece forward only when a member-facing need and Scott’s approval warrant it. The December 18 handoff keeps the full requirements. The B4 foundations, rules, and historical records stay in place.

- **B5b** formal positions, appointments, officer and vacancy management, historical assignment screens, and complex Trustee-dependent workflows.
- **B5c** comprehensive delegation administration and a searchable audit UI. Only the minimal group-scoped coordinator setup in 1B is prioritized.
- **B6** advanced public projections, named rosters, and verified account-to-assignment linking. A minimal approved group display is allowed where 1A needs it; no public member directory.
- Full credential verification and renewal, advanced matching and ranking, complex recruitment and appointment workflows, moderator queues beyond the simple interest flow, and advanced notification delivery and channel integrations.
- **D9** partner relationship management, detailed impact and donation reporting, official Heart of the Community summaries, and automated reporting and award calculations. Public links to verified resources and basic service records (4A, 4B) do not depend on these.
- **D11** optional external forwarding and official disclosures, off by default. No bulk export.
- Forum or discussion platform, membership rolls, financial management, election operations, external paid services, and automatic production activation.

C7 (group links) and C8 (private expressions of interest) are absorbed into milestone 1A. Assignments never become a membership directory, and website grants never imply lodge authority. Do not mark Phase B5 complete until B5b and B5c ship.

### Delivery controls

- One pull request at a time from `develop` into `main`. No new implementation pull request until the preceding one is reviewed and accepted.
- Scott approves scope, the temporary preview, functional acceptance, merge, production deployment, and operational activation, each separately. A roadmap update alone does not authorize implementation.
- Never seed production, use real names or confidential records, enable production flags, contact partners, or send real notifications during development. Use fictional emulator scenarios and usable preview screenshots.
- Use targeted tests while building, then run every repository gate before the final push and verify the exact commit through CI and the preview. Do not weaken regression tests or quality gates. Any CI optimization is a separate approved workflow change; measure before redesigning.
- Review actual code, behavior, authorization, and tests independently, and keep member-visible acceptance criteria and approved exclusions explicit.

### Future volunteer hours features

Roadmap only. None of this is built. These features are specified here and delivered in milestone 4B. Coordinator views also depend on 1B (group-scoped coordinators).

**Two separate records, never merged**

- **Local service record (1907.fyi):** what happened, as recorded on this site. Its status is member-reported, coordinator-confirmed, or corrected.
- **Official reporting status (Moose International):** whether the member says they logged the hours in My Membership Record. It is always self-reported, and Moose International is the only system of record for official hours. 1907.fyi never reads, writes, or verifies it there.
- The interface always labels the two separately. No local status is ever worded as submitted to, received by, or accepted by Moose International.

**Service records**

- Fields: lodge name and number, date, activity, actual hours, internal or external work, optional group, optional link to an opportunity occurrence, a suggested activity type (Lodge Volunteer Activity or Moose-initiated Heart of the Community Activity), and a description the member can copy into My Membership Record.
- **Unscheduled work:** the opportunity link is optional. A member can create a record for lodge work done without a prior event or registration. An authorized coordinator can create or confirm one for a member of their group. Records without an opportunity are labeled member-reported until confirmed.
- Each record says whether hours are member-reported or coordinator-confirmed, and keeps corrections visible rather than silently overwriting.
- A registration or a scheduled shift length is never treated as actual hours.
- No double counting: at most one record per person per occurrence. A record for unscheduled work on the same date and group as an existing record shows a duplicate warning before saving.
- Data model: extends the per-user registration path or adds an owner-private record under `users/{uid}`, decided in that increment. No new collection is created before approval.
- Acceptance: actual hours are entered, not derived; the suggested type is labeled as a suggestion; only the owner and authorized coordinators can read a record; unscheduled records work with no opportunity.

**Personal reporting status**

- Status per record: pending, marked as logged with Moose International, or not applicable, set by an **I’ve Logged My Hours** action.
- Always labeled self-reported. It is never Moose International confirmation.
- Acceptance: the member can change it at any time; no one else can set it for them.

**Reminders**

- Reuse `services/notifications`, `reminderWork`, preferences, quiet hours, and push opt-in from [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). No new channel.
- Kinds: after an activity, for records still pending, and before a fiscal-quarter report deadline.
- Member reminders target the member’s own entry and update window, not the lodge’s report deadlines. The January 2026 instructions picture that window as the current fiscal quarter or one week after (p. 2). The lodge’s quarterly Heart of the Community report is due on the 15th of the following month. Reverify the live portal’s window against a current official source before any deadline reminder ships, and never promise late entry or correction.
- Acceptance: one reminder per record and kind, a cap per period, honored opt-out, and no reminder for records marked logged or not applicable.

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
- Attendance tracking and volunteer service records, including unscheduled work (milestone 4B)
- Recurring volunteer shifts with independent capacity (milestone 2B); waitlists stay deferred unless a slice needs them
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
- Public rosters, organization position/assignment/vacancy screens, grant editors, interest forms, and inferred appointments or vacancies (until their milestone or deferred backlog item is approved)
- Recording, submitting, or confirming hours with Moose International (see [Integration boundaries](#integration-boundaries))
- Scheduled jobs that rewrite announcement status (visibility stays a read-time check; the notification scheduler does not publish or expire announcements)
