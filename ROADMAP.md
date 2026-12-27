# Roadmap

The public site is a foundation: navigation, publishing rules, search, and an installable app shell. Member authentication, Firestore profiles, protected `/admin`, Firestore-backed calendar event management, Firestore-backed volunteer opportunities with member registration, administrator-managed Firestore announcements, and administrator website-account role management are in place.

**Public browsing stays available without authentication.** Sign-in is required only for write actions and for `/admin`.

Educational diagrams for lodge governance, Written New Business, membership meetings, committee decisions, financial oversight, One Moose and volunteer participation are on the related guides. They are static Mermaid-generated SVG flowcharts driven by `src/lib/diagrams/`, with compact HTML explanations, not a separate content system.

## Next content, in order

1. Confirm the current General Laws edition and keep the Resource Center link pointed at it.
2. Recheck the Social Quarters Rules and Regulations link (revised August 2025) at each re-verification of `/learn/social-quarters/`.
3. Publish officer duties and training from official handbooks and required courses, by linking those materials.
4. Keep the permanent election editorial policy: no candidate information, campaign materials, nominations, election schedules, open positions, or election results on this site. Direct members to the lodge for official election information. Learning Center pages may explain governing communication rules only.
5. Publish verified dates through `/admin/calendar/`. Demonstration entries are test-only fixtures in `tests/fixtures/content/`, not application content. Keep the source requirement. Leave the demonstration flag off. Do not seed production from this repository. Do not add election milestones to the calendar.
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
6. **Calendar and event management** — Firestore `calendarEvents` and append-only `calendarEventAudits`; public calendar merges live published/cancelled events with published Markdown events (demonstrations are test-only fixtures); `/admin/calendar/` create/edit/preview/publish/cancel/archive with America/New_York recurrence; separate production Firestore deploy job; emulator rule and browser coverage.
7. **Volunteer management and member registration** — Firestore `volunteerOpportunities`, per-user `registrations/{uid}`, private metadata, and append-only `volunteerAudits`; public board and shareable detail URLs; authenticated sign-up/cancel with atomic capacity; organizer dashboard and private rosters; calendar merge of published opportunities; demonstration Markdown exists only as draft test fixtures and never writes commitments. Recurring schedules save each date as its own opportunity (milestone 2B, done in PR #34). Attendance and help reporting hours to Moose International followed in milestone 4B; waitlists remain deferred, and the site keeps no volunteer hours.
8. **Operational announcements** — Firestore `announcements`, private metadata, and append-only `announcementAudits`; `/admin/announcements/` for administrators only, with preview, scheduling, pinning, publish/unpublish/archive, and an election-content warning; live notices merge into `/updates/` by category and pinned notices appear on the homepage. Visibility is decided at read time from `publishAt`/`expiresAt`. The notification scheduler does not rewrite announcement status (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).
9. **My 1907 personal dashboard** — `/account/` shows a signed-in dashboard with commitments, upcoming events, pinned updates, role-aware quick actions, and private `users/{uid}/savedItems` bookmarks for articles, events, opportunities, and announcements. Public browsing and Google sign-in remain available without requiring authentication to read the site.
10. **Notifications** — Optional inbox reminders and browser push. Members set preferences, quiet hours, and push opt-in on My 1907. A Cloud Run reconciler creates `reminderWork` from registrations and saved calendar items; clients cannot create jobs. Cloud Scheduler in `us-central1` ticks the worker. FCM reuses `public/sw.js` at `CACHE_VERSION` v5. Election-pattern copy is suppressed. Blaze is active; Firestore is nam5. Provisioning and production deploy stay behind Scott’s approval and the gates in [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md). Preview must not deploy this stack or send real notifications.

### Done in the organization plan

1. **Phase A: educational organization model** — the eleven standing committee profiles, the committee directory, and the organization chart, all source-controlled and cited. See [docs/ORGANIZATION.md](docs/ORGANIZATION.md).
2. **Phase B4: operational data foundation** — explicitly authorized private Firestore collections for officer and group positions, assignments with historical terms, explicitly verified vacancies, standing committee configuration, proposed and recognized local committees, member-led initiatives, recruitment configuration, target-scoped evidence locators, the Trustee structure, capability-scoped group grants, version-stamped verification and publication approval, and append-only audits. Rules, indexes, a transactional adapter and emulator tests only. Writes and delegated reads stay off until Scott sets `organizationSettings/control` with the Admin SDK and a build sets `PUBLIC_ORGANIZATION_OPERATIONS=true`. No public data, no production records.
3. **Phase B5a: organization administration (groups + Trustee settings)** — private `/admin/organization/` overview, group list/detail, standing overlays (all eleven definitions visible without records), local/special/member-initiative configuration, evidence locators with reserved ids, and administrator-only Trustee settings. Scoped grants are a narrow organization-path exception (not a role promotion). `PUBLIC_ORGANIZATION_OPERATIONS` and `organizationSettings/control.enabled` stay default-off / fail-closed. Preview may show disabled controls; mutations are emulator-only. See [docs/ORGANIZATION.md](docs/ORGANIZATION.md#phase-b5a-organization-administration).

### Member-first implementation sequence

Status verified against `main` on December 20, 2026: Phase A merged in PR #21, Phase B4 in PR #22, and Phase B5a in PR #24 (`2019803`). B5 as a whole is not complete; B5b and B5c are deferred below. This sequence, approved by Scott on December 20, 2026, replaces the implementation order in the December 18 remaining-work handoff. That handoff remains the reference for the architectural, editorial, governance, security, privacy, and engineering constraints and for the full requirements of deferred work. This file is the single authoritative implementation roadmap; do not keep competing roadmap documents in the repository.

Each milestone is a product outcome, not necessarily one pull request. Deliver the smallest usable vertical slice at a time, and prioritize visible member value over comprehensive administrative tooling. Reuse what exists: the committee pages and B5a group records, calendar, announcements, volunteer opportunities and registrations, My 1907, website roles, scoped grants, and the notification worker. Do not build a second registration system, calendar, role system, CMS, or member directory. A website account or a coordinator grant never establishes Moose membership, lodge office, committee appointment, or authority. Organization operations stay fail-closed, and public browsing stays available without sign-in.

| Order | Slice | Status |
| --- | --- | --- |
| 1 | 4A(i) Volunteer hours guide and official reporting link | Done, PR #25 (`0e813a0`) |
| 2 | 4A(ii) Committee Startup and Operating Toolkit | Done, PR #26 (`2601cd1`) |
| 3 | 1A Committee page association and private interest | Committee sign-ups merged, PR #27 (`1ff99ee`); C7 volunteer associations delivered with 2A; event and announcement associations complete in this pull request, pending review |
| 4 | 1B Group-scoped coordinator work queue | Done, PR #28 (`64c86bd`) |
| 5 | 2A Group-linked opportunities with task and role capacity | Done, PR #31 (`9340ddc`) |
| 6 | CI/CD optimization | Done, PR #32 (`147a299`) |
| 7 | Content usability cleanup | Done, PR #33 (`34a5e2e`) |
| 8 | 2B Recurring per-occurrence signup | Done, PR #34 (`b5e4b18`) |
| 9 | 3A Opt-in skills profile and contact preferences | Done, PR #35 (`796de32`) |
| 10 | 3B Authorized skills search and private invitations | Done, PR #36 (`6711079`) |
| 11 | 4B Volunteer attendance and Moose International reporting assistance | Done, PR #37 (`bb501a9`) |
| 12 | Site-wide editorial review | Done, PR #38 (`8fce1b8`) |
| 13 | Knowledge base integration | Done, PR #39 (`fbf9239`) |
| 14 | Leadership directory: public directory, administrator editing and portraits | The live directory is released: names, biographies and portraits come from entries administrators publish, and the static roster is retired. See [docs/ORGANIZATION.md](docs/ORGANIZATION.md#leadership-directory) |
| 15 | Incremental committee tools and reporting enhancements | As needs arise |

Milestone 4A (educational toolkit and official reporting link) runs first because the member-first plan allows an approved standalone slice of it to move earlier. Milestone numbers below follow that plan.

Two planned enhancements come after 2A and before recurring volunteer shifts (2B). Neither was implemented in 2A; each needs Scott's approval of its own scope.

- **CI/CD optimization.** A separate workflow change that shortens the feedback loop of the CI and preview pipelines without weakening any gate. Measure the current run times first, then redesign. The Firestore-before-Hosting production order, preview isolation from production Firestore, and the requirement to verify the exact commit stay unchanged.
  - **Done, PR #32 (`147a299`).** Measured first: each change was fully verified up to three times (develop push, pull request, merge), at about 23 billed minutes per run. Now the pull request into `main` is the one authoritative verification. A `develop` push with an open pull request is not verified twice. The merge promotes the pull request's verified artifact after provenance checks instead of rebuilding: same source tree, successful and trusted run, intact archive, current build configuration. Promotion fails closed, with a documented recovery that needs Scott's approval. Every pull request still gets every suite. The verified artifact is checked against GitHub's digest before it is opened, and its archive entries are validated before anything is written. Production deploys queue first in, first out (`queue: max`) with in-lock freshness checks, so an older run cannot displace a newer one, and reruns promote only the bundle of the attempt that was verified. Runner minutes per pull request roughly halve, and merge-to-live drops from about 17 minutes to about 3. All gates, the WIF identities and the workflow triggers are unchanged. Requiring `verify / verify` and up-to-date branches on `main` remains Scott's decision. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#verified-artifact-promotion).
- **Content usability cleanup.** A pass over existing member-facing pages and copy for plain language, consistent labels, and easier navigation, before 2B adds more volunteer screens. Use only verified sources, keep drafts unpublished, and keep the permanent election editorial policy. This is not new educational content.
  - **Done, PR #33 (`34a5e2e`).** From Scott’s December 21 walkthrough:
    - The Log Volunteer Hours action now appears once, near the top of the volunteer board.
    - My 1907 opens with Quick access, and organizer tools are listed separately.
    - My commitments has a useful empty state and a clear way back to the board.
    - Written New Business is rewritten around the verified referral process, with a plain next step for handing an item in. The first-meeting book-drive example uses plain language.
    - The Committee Startup Guide has a Start here introduction, ten-step navigation, a “How to read this guide” source key with consistent labels, a template link in every step, and collapsible committee examples.
    - Committee pages explain the four ways to take part, and the proposed Kitchen Committee is easier to find.
    - The Resource Center explains which document covers what.
    - The labels section at the end of each article is compact.
    - The officer and committee-chair pages have more verified detail.

    No new data, collections, roles or services.
  - **Proposed Kitchen Committee.** An actual local initiative. The Committee Startup Guide presents it as a proposed local initiative, not one of the eleven standing committees: its aim of regular, sustainable food service, its proposed responsibilities (distinct from delegated authority) and the path to establishment. The site claims no authorization, chair or members for it, and has no records or recruitment for it.
  - **Editorial reviews (done, PR #38, `8fce1b8`).** Published pages lead with what members need and drop internal backlog wording. Established local context (three Trustees, no local bylaws, Moose International Social Quarters rules, kitchen status) shapes the pages without being re-requested. A Social Quarters rules guide covers the August 2025 Rules and Regulations. The few outstanding items, the officer roster and committee leadership, are tracked privately in [docs/editorial/Local-information-follow-up.md](docs/editorial/Local-information-follow-up.md).
  - **Knowledge base integration (done, PR #39, `fbf9239`).**
    - The Learning Center groups its guides by theme: Membership, Meetings and participation, Committee and officer guidance, and Site help and printable references.
    - New membership services guides and a special membership meetings guide.
    - The Resource Center lists 19 official resources, with document directories labeled apart from single documents.
    - Seven printable quick references, each fitting on one page in Chromium.
    - A Moose International services shortcut in My 1907.
    - Three unpublished drafts were retired, with no redirects needed.
    - Navigation, Announcements and the election editorial policy are unchanged. The publication inventory is in [docs/editorial/Knowledge-base-integration.md](docs/editorial/Knowledge-base-integration.md).
  - **Future considerations, not scheduled.**
    - Electronic submission of written New Business.
    - A suggestion box, or email integration and tracking for submitted items.
    - A dedicated kitchen page, once the lodge establishes the committee.
    - An officer roster page, once the roster is provided and cleared for publication.

#### 4A(i). Volunteer hours guide and official reporting link

A source-checked Learning Center guide at `/learn/volunteer-hours/` and one shared **Log Volunteer Hours** action that opens Moose International’s Volunteer Time page (`https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx`) in a new tab, with a My Membership Record fallback. The destinations live only in `src/lib/volunteer-hours.ts` and render only through `VolunteerHoursAction.astro`. The action appears once, near the top of the volunteer board, and in full on the guide itself. My 1907, My commitments and opportunity detail pages do not repeat it. The Learning Center, the Heart of the Community committee page and the homepage quick links link to the guide. Demonstration listings do not show it. No new data, collections, services, or notification channels. Recheck the portal address and the guide’s sources before each re-verification.

#### 4A(ii). Committee Startup and Operating Toolkit

Merged in PR #26 (`2601cd1`). It is educational and static: no new data, collections, services, roles, notification channels, or service-worker changes. File and route details are in [docs/ORGANIZATION.md](docs/ORGANIZATION.md#committee-startup-and-operating-toolkit).

- **Committee Startup Guide** (`/learn/committee-startup-guide/`): ten steps — purpose and responsibilities, direction from lodge leadership, scope and authority, recruiting and skills, objectives, the first meeting, an initial operating plan, approvals, the meeting and reporting schedule, and measuring progress. Examples for all eleven standing committees are generated from the Phase A profiles (two cited responsibilities each) plus a short editorial `startup` list in each profile file. The proposed Kitchen Committee, technology support and community volunteer coordination are described as labeled proposed initiatives, with the website's volunteer tools kept distinct from lodge authorization, with the special-committee path (handbook p. 41) and the activity-group path (General Laws §46.16–46.17).
- **Committee authority and approval guide** (`/learn/committee-authority/`): routine planning, work within authorized responsibilities, recommendations for the Board of Officers, matters for the membership, money and other obligations, and activities that need Moose International. Every paragraph is labeled General Laws, handbook guidance or suggestion, with sections and pages. Where the sources are silent the guide says to ask the lodge.
- **Template library** (`/learn/committee-templates/`): one source per template in `src/lib/toolkit/templates.ts`, rendered as a printable, mobile-friendly page, a Word-compatible `.rtf` download and a plain `.txt` download, plus a print-all page. No account, no new dependency, no document service, no stored documents. Offline use comes from downloaded or printed copies and the existing network-first page cache.

**The eleven templates** (replaces the list recorded with PR #25):

1. Committee charter — mission, objectives, scope, authority and responsibilities
2. Startup checklist — committee initialization
3. Initial meeting agenda — priorities, responsibilities and meeting cadence
4. Recurring meeting agenda — routine committee discussions
5. Meeting notes — discussions, recommendations and action items
6. Annual operating plan — objectives, activities, resources and anticipated expenses
7. Project proposal — proposed activities and required approvals
8. Action item register — responsibilities, deadlines and progress
9. Monthly committee report — accomplishments, activities and outstanding needs
10. Written New Business — proposals requiring formal lodge consideration
11. Leadership handoff — responsibilities, outstanding projects and relevant records

- Templates hold no names, member data, or lodge records, and each says it is a recommended template, not a Moose International form. Meeting notes, the monthly report and the handoff carry a notice to keep Application Review, Financial Review, executive-session and personal member information out.
- The Written New Business template follows `/meetings/written-new-business/`. It is never forwarded and creates no submission.
- Live opportunities and sign-ups stay in the existing volunteer system. Hours are logged by each member with Moose International; the monthly report says it submits hours for no one.

**Acceptance:**
- A new chair of any of the eleven standing committees can follow the ten steps, see what needs approval, and prepare a charter, agenda, plan, action items, report and handoff.
- Every template prints cleanly, reads on a phone, downloads as `.rtf` and `.txt`, and works offline once downloaded or printed.
- All guidance is cited and labeled; proposed local committees are never presented as approved; nothing claims lodge approval or stores confidential material.

#### 1. Committee participation and coordination

**Member outcome:** browse committees and initiatives, understand what they do, express interest privately, and see related activities and updates.
**Coordinator outcome:** manage the practical work of the group they are authorized to support, without administrator access to the rest of the site.

- **1A.** Associate committee pages with B5a group records and related published events, opportunities, and announcements through existing channels and approvals (this absorbs C7). Keep the static, source-verified definitions. Never expose private organization records or identifiers to public clients; use a minimal approved display or the static fallback. Add a private expression-of-interest flow: sign in, choose the group and how to help, submit, see confirmation and status, and withdraw from My 1907 (this absorbs C8). Interest is not appointment, official membership, or a volunteer commitment. Chair eligibility and formal recognition stay separate.
  - **Committee sign-ups (merged, PR #27, `1ff99ee`).** Implemented: a minimal public display per approved group (`organizationPublicGroups`, derived from the approved B5a record and kept in step by every group save), the interest action on standing committee profiles, “Accepting interest” badges and a local committees and initiatives list on the directory, a page for each listed local group, a sign-in, choose, review and submit flow, **My committees** in My 1907 with withdrawal and resubmission, and an administrator-only review screen at `/admin/organization/interest/`. One interest record per account and group (`organizationInterests/{uid}__{groupId}`); rules enforce ownership, open recruitment, permitted modes, dates, the review date and the release control. Rules also stop public reads of a display after its review date. Members, the flow and the review screen clear on every account or access change, and administrators can page through every request. No chair recruitment is shown or accepted. Details are in [docs/ORGANIZATION.md](docs/ORGANIZATION.md#milestone-1a-committee-sign-ups).
  - **C7 volunteer associations (2A):** a committee or local group page lists its published, upcoming opportunities under Related, and each opportunity links back to its sponsor's public profile.
  - **C7 events and announcements (complete in this pull request, pending review).** Event publishers and administrators can choose a related committee or group in the calendar editor, and administrators in the announcement editor. The choices are the same as a volunteer opportunity's sponsor: a standing committee, or a local group with a current public display. The association is the existing optional `groupId` field on the event or announcement, checked by the same Firestore rule as an opportunity's sponsor. An edit can keep a group whose display has since lapsed, but cannot switch to one. CSV imports, bulk publishing and status changes keep it. There is no new collection, role, approval step or publishing path. Each committee page and local group page has one **Events, announcements and volunteering** section. It lists upcoming dates of published or cancelled events, live announcements and open volunteer opportunities, and shows only the lists that have items. When nothing is posted, it says so in one sentence, followed by links to the calendar, announcements and volunteer board. Event and announcement pages link back to the related committee. Drafts, scheduled or expired announcements and private records never appear. Details are in [docs/ORGANIZATION.md](docs/ORGANIZATION.md#committee-related-activity-c7).
  - With C7 complete, milestone 1A is done. Coordinator review of interest is delivered in 1B.
- **1B.** A minimal group-scoped coordinator work queue, using existing access and grant mechanisms with deliberate narrow extensions. A minimal way for an administrator to designate or revoke a website coordinator is in scope; the full grant editor, audit browser, and appointment and vacancy screens are not prerequisites. An administrator-only workflow is acceptable first if coordinator access follows promptly. No automatic role promotion, public member list, or broad read of account profiles.
  - **Committee Coordinator Work Queue (done, PR #28).** Implemented: a `review-interest` grant capability, scoped to one group and never implied by another capability or role; a **Website coordinators** section on the administrator's group page to designate a registered account, see expiry, renew lapsed access and remove access, through the existing version-checked, audited grant transactions; an explicit, unchecked opt-in on the interest form to share name and email with the group's website coordinators, with **Share with coordinators** and **Stop sharing** in My committees; and the coordinator queue at `/admin/organization/interest/`, reached from My 1907 and the organization overview, showing each shared request's name, email (a `mailto` link), preference and submission date, with Refresh and paging. Requests from before 1B, unshared requests and withdrawn requests never appear. Coordinators cannot read account profiles, group records, evidence, audits, other grants or settings. Details are in [docs/ORGANIZATION.md](docs/ORGANIZATION.md#milestone-1b-committee-coordinator-work-queue). Not included: notifications, messaging, exports, status changes, appointments, scheduling or workspaces. The `review-interest` capability does not authorize volunteer management.
- A member-led initiative is not automatically lodge-approved. No forum, chat system, or project-management product.
- Acceptance: a fictional Kitchen or Technology group has a published description and related existing content. A signed-in account can express interest and later withdraw. Only an authorized coordinator for that group can review it; unrelated coordinators and anonymous visitors cannot. Verify signed-out browsing, empty states, mobile use, revoked access, and no production writes.

#### 2. Practical volunteer opportunities and recurring shifts

**Member outcome:** see what help is needed, choose a specific shift, sign up or cancel, and see commitments in My 1907.
**Coordinator outcome:** schedule recurring work, set practical roles and capacity, and see whether a shift is staffed.

- **2A.** Extend existing opportunities and registrations with a group association, internal lodge versus external community service, and simple role or task labels (for example kitchen cook, prep, cleanup) with capacity. Show dates, time, tasks, number needed, prerequisites, accessibility, supplies, and contact or instructions.
  - **Practical Volunteer Opportunities (done, PR #31).** Implemented: organizers set an optional sponsoring standing committee or local group with a current public profile, lodge work or community service, up to six roles with their own capacity (the total is the sum), and optional tasks, physical requirements and accessibility, age restrictions, supplies, dress and instructions. Members browse without signing in, see each role's remaining places, choose a role, confirm, see the role in My commitments and My 1907, and cancel to release the place. Full roles are shown as full and cannot be chosen. Organizers see a staffing summary per role in the editor and the organizer dashboard, with role names on the private roster. Security rules enforce per-role capacity atomically in the existing sign-up transaction; an organizer save cannot drop or understate a role's commitments. Opportunities and registrations from before roles keep one general role. Not included: recurring shifts (2B), waitlists, skills, invitations, attendance or hours, new notifications, and calendar or announcement associations. A sign-up is a commitment, not proof of attendance or hours. Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **2B.** Individually registerable recurring occurrences, only as needed, reusing calendar recurrence, Eastern time, and stable occurrence identity. No separate scheduling engine if the existing architecture can support it. Waitlists stay deferred unless a slice needs them.
  - **Recurring volunteer opportunities (done, PR #34, `b5e4b18`).** Milestone 2B is complete.
    - In the existing opportunity editor, an organizer can choose Does not repeat, every week, every month on the same date, or every month on the same weekday (such as the first Friday). They set a required last date, clear any dates to skip, and preview every date with its weekday, times, roles and capacity before anything is saved.
    - A schedule is limited to 24 dates within two years, the same as the calendar. A longer schedule is refused with the limit explained; nothing is cut off silently.
    - Each date is saved as its own opportunity with its own capacity, roles, status, closing time, registrations, private record and audit. Saving is repeatable and never duplicates a date. An interrupted save stays unpublished, and Finish saving or Publish draft dates completes it from the details the organizer approved. A retry whose details differ is saved as a separate schedule, never merged into the earlier one. Publishing never reopens a cancelled, completed or archived date, and reports only the dates it actually published.
    - Members browse a schedule without signing in, choose one date and one role, and see a confirmation naming the date, weekday, times, location, role and instructions. They sign up for further dates separately and cancel one date without affecting the others. Each date is a separate commitment in My commitments and My 1907.
    - Organizers edit or cancel one date at a time. Its date never moves, and its times are locked once anyone signs up.
    - The dashboard shows staffing for each date by role (for example “Cook 2 / 2”), marks full, understaffed, empty and cancelled dates, and keeps rosters private.
    - The calendar shows each published date once, on its own date and link. The sponsor's committee page lists the upcoming dates.
    - Not included: editing every date of a schedule at once, moving a date, extending or shortening a saved schedule, waitlists, automatic enrollment, attendance or hours, and new notification categories.
    - Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#recurring-shifts-milestone-2b).
- Preserve consent, cancellation, and atomic capacity. Registration is never proof of attendance. Never infer commitments or count an invitation as a registration. Rosters stay private to the authorized organizer or scoped coordinator.
- Acceptance: a fictional kitchen coordinator posts Friday shifts for two cooks and three helpers; members register for individual tasks, cancel, and see their own commitments; the coordinator sees coverage, not a public roster. Test concurrent last-slot signup, a cancelled occurrence, unrelated-coordinator access, existing unlinked opportunities, and calendar duplication.

#### 3. Opt-in volunteer skills and matching

**Member outcome:** offer skills and time for lodge work, external community service, both, or neither, and control whether and how coordinators make contact.
**Coordinator outcome:** for a specific opportunity, find people who offered suitable help and invite them to register.

- **3A.** A small editable skills catalog (kitchen, setup and cleanup, maintenance, carpentry, plumbing, electrical, HVAC, grounds, technology, administrative, event support). Member-selected skills, experience, broad availability, one-time or recurring preference, and optional self-reported qualifications. Self-reported credentials are never shown as verified or as permission to perform regulated work; no credential uploads. Private per-account preferences, separate from Google sign-in identity and registration snapshots, with opt-in contact scope, optional contact email or phone, preferred channel, explicit invitation consent, and edit, pause, and withdraw.
  - **Volunteer Skills Registry (done, PR #35, merge commit `796de32ba6f1f20a2da7116e3f3a7c8f78110c61`).** Milestone 3A is complete.
    - Share Your Skills is reachable from My 1907 Quick access, Get Involved and the volunteer board, at `/account/skills/`. It is optional; no profile is needed to browse, sign up or join a committee.
    - A member chooses any number of skills from six categories (kitchen and food service, building and maintenance, technology, events and activities, administrative and professional, community service), each with an optional experience level (Willing to learn, Some experience, Experienced, Professional experience), plus optional other skills, experience, qualifications in their own words, preferred kinds of work, lodge or community service or both, kinds of commitment (one-time, recurring, occasional, urgent), general availability with a short note, and contact choices (on this website, by email using the sign-in address, or by phone with a number). Everything except one skill is optional, and the optional sections are collapsed.
    - Before the first save the page explains what is collected, why, who can see it, how it is used and how to pause or withdraw, and asks for an unchecked agreement. The notice version and time are recorded.
    - The member can edit, pause, resume and withdraw. Withdrawing deletes the profile and contact choices. Pausing and withdrawing never change volunteer sign-ups or committee requests. My 1907 shows Not participating, Active or Paused with a link.
    - Only the owner can read or write the profile; organizers, coordinators and administrators have no access, and there is no list, query, directory or export. Qualifications are self-reported and never verified, and the page says a profile does not authorize regulated work. Members are asked not to enter license, certificate or identification numbers; refusing long digit runs is only a limited safeguard and cannot catch every such number.
    - Every profile has an immutable `profileId`, shared by its contact document. Saves, pause, resume and withdrawal name the profile and revision they started from, so a window left open on a withdrawn profile can never change or delete a profile created later, even at the same revision.
    - The taxonomy is one file (`src/lib/volunteers/skills.ts`); adding a skill or category needs no rules or data change. There is no admin editor for it.
    - Not included in 3A: any organizer search or view of profiles, matching, invitations, outbound email or SMS, new notifications, verification or background checks, attendance and hours. Search and invitations followed in 3B, with a separate notice and fresh consent.
    - Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#volunteer-skills-registry-milestone-3a).
- **3B.** Matching only over active opt-in profiles within authorized work and scope, through bounded rules-enforced queries or a minimal controlled view. Never download unauthorized profiles and filter them in the browser. Account-visible invitations direct people to the existing signup flow. No automatic registration, no new SMS or email service, no unapproved push, no disclosure without specific consent, no public searchable directory, no blanket coordinator access, no bulk export.
  - **Authorized skills search and private invitations (done, PR #36, `6711079`).**
    - **Registry extension (December 24, 2026).** Add a private Volunteer Skills Registry from My 1907 and Admin for administrators and active `find-volunteers` grant holders. Search before scheduling, within explicit lodge/community sharing consent renewed under the new notice. Invitations still require actual open sponsored opportunities; administrator access does not expose previous coordinator invitations. No public directory, export or direct contact details. The original 3B authorization notes below describe the initial opportunity-scoped release.
    - **Consent.** Organizer search is a separate, optional choice on the skills page, for lodge opportunities, community service opportunities or both, with its own notice (what organizers see, who can search, what may be sent, how choices are respected, stopping) and its own unchecked agreement, versioned apart from the 3A notice. Existing 3A profiles stay private until their members opt in; nothing was migrated. Turning search on, widening it, or carrying an agreement to an older notice needs fresh agreement; narrowing or turning it off does not. Search also needs “On this website” as a contact choice, because invitations arrive only in My 1907.
    - **Authorization.** A new `find-volunteers` grant capability for one committee or group, given, renewed and removed by an administrator in a **Find volunteers access** section on the group page, with expiry and the existing audited grant transactions. It stands alone: no website role, administrator status, coordinator review or other capability implies it. Every search and invitation must start from an open opportunity, still taking sign-ups, that the same group sponsors. Firestore rules enforce all of it, together with the organization operations switch, on every query and write.
    - **Search.** From an opportunity (a **Find Volunteers** link appears for grant holders, and on the organizer dashboard) the coordinator filters by skill, minimum experience, availability and commitment, from the central taxonomy. Results come from a minimal searchable copy (`volunteerDiscovery/{uid}`): display name, skills and levels, kinds of work, commitments, availability and the lodge or community choice. It never includes contact choices, email, phone, free text, qualifications or account details. The copy exists only while the profile is active, agreed to the current notice and reachable on the website, and the rules keep it in step with every profile write, so a pause, withdrawal, search turned off or a notice change removes it at once. Queries are limited to 25 per page, ordered by account id, with no ranking, scoring or automatic matching, and with a notice that results are self-reported. Owner-only profile and contact documents are unchanged.
    - **Invitations.** Up to ten members at a time, for one specific date and an optional suggested role, with an optional note of up to 300 characters (election material refused), after a preview. One invitation per member and date; repeats, double submits and two coordinators at once find the first. An invitation never registers, reserves a place, assigns a role, records attendance or hours, or appoints anyone. Statuses are Pending, Declined, Accepted, Withdrawn by organizer and No longer available (shown, never stored, when the opportunity is filled, cancelled or closed). Accepted is recorded only in the same write as a confirmed sign-up and stays as the member's answer if they cancel later; staffing follows sign-ups. Members already signed up for a date are not invited to it.
    - **Sponsor.** Organizers can still move a date to another group. Organizer access to invitations requires the sending group to still sponsor the date, so the former group loses access at once, the new group never sees earlier invitations, and members keep theirs. (Fixing the sponsor once invitations exist was set aside: it exceeded the rules expression limit on the largest organizer saves.)
    - **Members.** My 1907 shows a one-line pending count under Quick access only for members who have received an invitation. `/account/invitations/` lists pending invitations and history. **Review and sign up** opens the opportunity with the suggested role preselected when it still has places, or explains that it is full or no longer offered; the member chooses and confirms through the usual sign-up. Signing up marks the invitation accepted in the same transaction. Declining is optional and not held against anyone.
    - **Coordinators.** The Find Volunteers page shows staffing separately from invitations (needed, confirmed registrations, pending invitations, remaining positions, per role); pending invitations never count toward capacity. Coordinators can withdraw pending invitations and invite again after a withdrawal.
    - **Lifecycle.** Losing access (revocation, expiry or the operations switch) denies search, invitation reads and withdrawals at once, clears the page and drops late answers. Once an opportunity is filled, cancelled or closed it can no longer be searched from or invited to. Pending invitations stay with the member, who can still sign up or decline; they lapse to No longer available when the opportunity closes. A member who pauses or withdraws disappears from search and cannot be invited again; earlier invitations stay in their history.
    - Not included: automatic matching or registration, public directories, exports, email, SMS or push for invitations, inbox notices (inbox creation stays server-only and no new service was added), unrestricted messaging, qualification verification, background checks, waitlists, attendance, hours, Moose International integration, appointments, series-wide invitations, and new committee workspaces. Website administrators cannot search unless an ordinary account they use holds the grant.
    - Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#skills-search-and-invitations-milestone-3b).
- Acceptance: a fictional volunteer offers kitchen experience and Friday evenings; the scoped coordinator finds and invites them; they accept by registering or decline. Pause, withdraw, and revocation stop new matching and contact. Members who never join the registry can still sign up.

#### 4B. Volunteer attendance and Moose International reporting assistance

**Member and coordinator outcome:** organizers record who attended a volunteer date, and each member who attended gets help logging their own hours with Moose International.

**Roles of each system.** 1907.fyi handles discovery, scheduling, coordination and participation: opportunities, sign-ups, rosters and attendance. Moose International is the authoritative system of record for volunteer hours. The site keeps no hours of its own, so members never enter the same hours twice. This revised scope replaces the earlier plan for local hour records; those features moved to [Future — Moose International Volunteer Reporting Integration](#future--moose-international-volunteer-reporting-integration).

- **Done, PR #37 (`bb501a9`).**
  - **Attendance.** One record per registered member per date (`volunteerOpportunities/{id}/attendance/{uid}`): Not yet recorded (no record, the default), Attended or Did not attend. It sits beside the registration and never changes it, the staffing counts or the capacity. Nothing records attendance automatically: not elapsed time, not a sign-up and not a cancellation. Each date of a repeating schedule has its own attendance.
  - **Integrity.** Every change moves a version up by one and writes an append-only audit (`attendanceAudits/{uid}__v{n}`) in the same request. A change against an outdated version is refused, so two organizers cannot overwrite each other, and a retried request cannot write twice. A lost response is read back and reported only if this change is confirmed; otherwise the page says the outcome is unknown and reloads. Attendance opens when the date starts, in Eastern time, including the daylight saving switch hours, and is refused before then; the rules, the page and the notification worker use the same start instant. The first record needs a confirmed registration; a record may be corrected or cleared later, even if the member cancels.
  - **Who records it.** Website volunteer organizers and administrators, and members an administrator gives the new `record-attendance` grant for the sponsoring committee or group, from an **Attendance access** section on the group page (expiry and audited grant transactions as in 1B and 3B). Interest review and find volunteers access do not include it. Nobody records their own attendance. Grant holders read the roster of their group's dates only once each date has started, and then only confirmed sign-ups (plus a cancelled one that already has attendance), keeping each member's name, role and status; they cannot read other cancelled sign-ups or the change history. Firestore rules enforce all of it, with the organization operations switch.
  - **Organizer roster.** `/account/attendance/?id=…`, linked from the opportunity page and the organizer dashboard once a date starts: title, date and time, location and sponsor, then each registered member's name, role and state with three buttons that work on a phone. A summary of Registered, Attended, Did not attend and Not yet recorded is shown apart from staffing. No hours, financial values, scores or statistics. The page rechecks access on focus, when the connection returns, every 15 seconds and when a grant expires, and clears the roster when access ends (the 3B pattern).
  - **My commitments.** Past dates show the member's own attendance. If it looks wrong, the member is told to contact the organizer. Only for Attended, a collapsed **Report volunteer hours** panel shows the lodge, date, activity, role and sponsoring group, a factual description of up to 250 characters, and a note that attendance does not decide whether the activity can be reported and that eligibility and activity type may need confirmation, with **Copy activity description**, **Open Moose International** (the Volunteer Time page), **Copy description and open Moose International** (with fallbacks when the clipboard or a pop-up is blocked) and **View reporting instructions**. It stores nothing, and never says hours were recorded or submitted.
  - **No activity type is suggested.** The site does not suggest Lodge Volunteer Activity or Moose-initiated Heart of the Community Activity for any opportunity: opportunity records do not establish eligibility under the verified sources, which do not address cleaning, repairs, event setup or committee work, and attendance only says the member was there. The panel links to the guide and says eligibility and type may need confirmation.
  - **Unscheduled work.** The **Log Volunteer Hours** action stays near the top of the volunteer board, and the guide says no 1907.fyi account or sign-up is needed to log hours. There is no local form.
  - **Optional reminder.** One inbox or push note, "Thanks for helping with [activity]. If this activity can be reported, you can record the hours you worked with Moose International. Whether it counts, and which activity type applies, may need confirmation.", after an organizer records Attended. It never implies the activity qualifies. It reuses the notification worker, preferences (a new switch, off unless the member turns it on, so older preference documents stay opted out), quiet hours and push opt-in. One per member per date, only for attendance recorded in the past week, rechecked before sending, and never for a cancelled registration, a cancelled date or Did not attend. No repeats and no deadline reminders. Production delivery stays off until Scott activates it.
  - Not included: everything in [Future — Moose International Volunteer Reporting Integration](#future--moose-international-volunteer-reporting-integration), exports, public attendance, and attendance for dates without a registration.
  - Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#volunteer-attendance-milestone-4b).
- Acceptance: three Friday kitchen dates with one member registered for all three. The coordinator records the first as Attended and the second as Did not attend, and leaves the third unrecorded. The member sees each state; only the first offers reporting assistance, whose copy action works and whose destination is Moose International; no hours are stored; and only the first qualifies for the optional reminder.

#### Incremental committee tools: private chair workspace

Future and incremental, after 1B (group-scoped coordinators). Roadmap only: nothing here is implemented. Each capability needs its own scope approval, follows the 4A(ii) templates, and starts as the simplest useful version. None is a prerequisite for sign-ups or volunteer participation, and the workspace is not a general project-management system.

- **Scope:** a private workspace for a chair or authorized coordinator of one group only. Access is enforced in security rules and server code through the existing group-scoped grants (B4/B5a, 1B). There is no administrator-wide default view beyond existing administrator rights, and no access for unrelated coordinators or the public.
- **Reuse, never duplicate:** the B5a group ids and records, scoped grants, 1A interest records, the calendar, volunteer opportunities and registrations (milestone 2), the skills registry (milestone 3), My 1907, the notification worker, `/admin/organization/`, and the future Community Partners Directory (D9). No second calendar, roster, contact directory, notification system or permission model.

**Capabilities, in priority order by demonstrated need.** Each starts with the template it replaces, so a chair can stop using paper only when the stored version is clearly better.

| Priority | Capability | Starts from | Reuses |
| --- | --- | --- | --- |
| 1 | Startup progress | Startup checklist | Group id; checklist item ids from the template |
| 1 | Charter and annual operating plan | Committee charter, annual operating plan | Group id; links to approvals recorded below |
| 1 | Meeting scheduling and agendas | Initial and recurring agendas | Calendar events (group-linked, private or published through existing approvals) |
| 2 | Action items and assignments | Action item register | Assignees chosen from the group’s interest records or registrations, by display name only |
| 3 | Monthly report preparation | Monthly committee report | Read-only counts from opportunities, registrations and 4B attendance; never records or submits hours |
| 4 | Private roster and responsibilities | Charter responsibilities table | Interest records and grants; no contact details beyond what each member shared with the group |
| 4 | Meeting notes | Meeting notes | Group id and meeting (calendar) id |
| 5 | Objectives and projects | Annual operating plan, project proposal | Opportunities for any volunteer work a project needs |
| 5 | Recommendations and approval tracking | Project proposal, Written New Business | Records what the lodge decided and when, with a locator to the lodge’s own record |
| 5 | Leadership transitions | Leadership handoff | Grants (revoke and grant), existing B4 assignment history |

**Data model (proposed, keyed to the existing group).** Documents under the existing `organizationGroups/{groupId}`, for example a `workspace/{docId}` subcollection, each with `groupId`, `type` (`startup`, `charter`, `plan`, `agenda`, `notes`, `action`, `report`, `proposal`, `approval`, `handoff`), structured fields that mirror the template, `createdBy`, `updatedBy`, timestamps, and a `status`. Approval records hold only what was decided, by which body (Board of Officers, membership, Moose International), the date, and an evidence locator; they never hold the decision text of confidential matters. Append-only audits reuse `organizationAudits`, and access reuses `organizationGrants`. The final shape is set in each capability’s scope review.

**Authorization boundaries.**
- Read and write only with an active grant for that `groupId`, checked in rules and server code. Revoking a grant removes access immediately. Unrelated coordinators, signed-out visitors and plain members get nothing.
- No public projection, shared download, public link or unrestricted query exposes workspace content. Exports, if ever approved, are scoped to one document and one group.
- Organization operations stay fail-closed: everything requires `organizationSettings/control` and `PUBLIC_ORGANIZATION_OPERATIONS=true`, as in B4.
- The service worker never caches workspace routes, which live under `/account/` or `/admin/`.

**Privacy and records.**
- **Never stored:** Application Review investigations or findings, Financial Review records, executive-session material, applications, restricted deliberations, official minutes, personal member information beyond what a member shared with the group, membership rolls, or financial records. Confidential document storage is out of scope.
- **Not official:** workspace notes, plans and reports are planning records, not the lodge’s minutes, reports, appointments or decisions. Approval tracking records an outcome the lodge reached through its own procedure; it never substitutes for that procedure, and nothing is forwarded automatically to the Board or the lodge.
- Chair eligibility, appointment and recognition stay outside the site. The permanent election editorial policy applies to every workspace surface.

**Dependencies.** 1A (interest records) and 1B (scoped coordinators) before any capability; milestone 2 before report counts from opportunities; 4B before attendance counts in reports; D9 before partner links.

**Acceptance per capability.** Only the scoped chair or coordinator can read and write it; revocation removes access at once; a fictional Kitchen Committee emulator scenario passes end to end; the matching template still works for chairs who do not sign in; no production writes during development.

**Testing per capability.** Firestore rules tests for every role and for revoked, unrelated and anonymous access; unit tests for the data shape and for refusing confidential fields; browser tests for the signed-in flow, empty states, phone layout and the signed-out fallback to templates; and the existing production-build checks that nothing is public or cached.

#### MVP acceptance scenario

A proposed Kitchen Committee is configured using the existing foundation. A member finds its page, expresses interest, and sees a Friday shift. An administrator authorizes a website coordinator for that group only. The coordinator posts roles and slots, reviews private interest, finds opt-in volunteers, invites them, and sees actual registrations. Members cancel and see their own commitments. After the shift, the coordinator records who attended, and each member who attended gets help logging their own hours with Moose International. The group never gains official recognition, appointment authority, or a public roster merely by using the site. A Community Volunteer initiative uses the same opportunity flow for external service without being portrayed as an officially recognized committee and without the internal skill-contact scope. This is a fictional target experience, not a production fixture or a statement about the actual lodge.

### Deferred backlog

Retained, not implemented automatically, and not a prerequisite for basic committee and volunteer participation. Pull a piece forward only when a member-facing need and Scott’s approval warrant it. The December 18 handoff keeps the full requirements. The B4 foundations, rules, and historical records stay in place.

- **B5b** formal positions, appointments, officer and vacancy management, historical assignment screens, and complex Trustee-dependent workflows.
- **B5c** comprehensive delegation administration and a searchable audit UI. Only the minimal group-scoped coordinator setup in 1B is prioritized.
- **B6** advanced public projections, named rosters, and verified account-to-assignment linking. A minimal approved group display is allowed where 1A needs it; no public member directory.
- Full credential verification and renewal, advanced matching and ranking, complex recruitment and appointment workflows, moderator queues beyond the simple interest flow, and advanced notification delivery and channel integrations.
- **D9** partner relationship management, detailed impact and donation reporting, official Heart of the Community summaries, and automated reporting and award calculations. Public links to verified resources, attendance and reporting assistance (4A, 4B) do not depend on these.
- **D11** optional external forwarding and official disclosures, off by default. No bulk export.
- Forum or discussion platform, membership rolls, financial management, election operations, external paid services, and automatic production activation.

C7 (group links) and C8 (private expressions of interest) are absorbed into milestone 1A. Assignments never become a membership directory, and website grants never imply lodge authority. Do not mark Phase B5 complete until B5b and B5c ship.

### Delivery controls

- One pull request at a time from `develop` into `main`. No new implementation pull request until the preceding one is reviewed and accepted.
- Scott approves scope, the temporary preview, functional acceptance, merge, production deployment, and operational activation, each separately. A roadmap update alone does not authorize implementation.
- Never seed production, use real names or confidential records, enable production flags, contact partners, or send real notifications during development. Use fictional emulator scenarios and usable preview screenshots.
- Use targeted tests while building, then run every repository gate before the final push and verify the exact commit through CI and the preview. Do not weaken regression tests or quality gates. Any CI optimization is a separate approved workflow change; measure before redesigning.
- Review actual code, behavior, authorization, and tests independently, and keep member-visible acceptance criteria and approved exclusions explicit.

### Future — Moose International Volunteer Reporting Integration

**Status: Deferred pending supported external capabilities.** Roadmap only. Nothing here is built, and no adapter, schema or collection exists for it.

**Desired experience**

1. An organizer records that a member attended a volunteer date (available now, milestone 4B).
2. The member is offered the activity's details for Moose International, with the date, activity and role already filled in, and an activity type only where Moose International or a verified source establishes it.
3. The member enters only the hours they actually worked and reviews the entry.
4. The member confirms the entry themselves, in a flow Moose International supports and authorizes.
5. Moose International records the hours in My Membership Record, its system of record.
6. The member sees, on 1907.fyi, only what Moose International confirms through a supported capability, never a status the site assumed.

**Potential approaches.** None of these is confirmed to exist or to be permitted. Each depends on Moose International offering it.

- A documented, supported API for volunteer time.
- OAuth or another delegated authorization the member grants and can revoke.
- Prefilled links that open the Volunteer Time form with the details completed.
- Deep links into the Moose Membership app's Volunteer Time screen.
- Bulk submission by an authorized lodge officer, if Moose International supports it.
- A structured data exchange (an export Moose International imports).
- Authorized browser-assisted completion that Moose International explicitly approves.
- A collaboration with Moose International to design one of the above.

**Prerequisites**

- A capability Moose International documents and supports, with written terms that permit this use.
- A privacy and security review of what would leave 1907.fyi, with each member's explicit consent.
- A design that keeps Moose International the system of record and never double counts.
- Scott's explicit approval of the scope, and separately of any production activation.

Until then, no speculative adapters, stubs, schemas or collections are added.

**Deferred features, moved here from the earlier 4B plan.** None is implemented and no schema is created for any of them:

- local volunteer-hour records and balances, including for unscheduled work
- coordinator confirmation of hours, and member-reported versus coordinator-confirmed status
- hour corrections and reconciliation against Moose International
- "I've logged my hours" tracking or any other reporting status
- hour dashboards and coordinator aggregate views of hours
- synchronization with Moose International
- aggregation of hours for committee, lodge or Heart of the Community reports
- fiscal-quarter or other deadline reminders about hours
- automated submission of hours

### Permanent boundaries

1907.fyi links to Moose International; it does not integrate with it unless a supported capability above is approved. In every mode, before and after any integration, it must never:

- ask for, receive or store Moose International passwords, session cookies, tokens or other credentials
- automate Moose International sign-in
- scrape Moose International pages, replay its requests, or reverse engineer its site or app
- read authenticated Moose International records
- submit hours on a member's behalf, or say or imply that hours were submitted, received or accepted
- imply that Moose International endorses, sponsors or is integrated with the site
- ask a member to enter the same hours twice: Moose International is where hours are entered

### Still ahead

#### One Moose follow-ups (evaluated, not built)

Evaluated with the One Moose editorial batch. Neither change is scheduled; each needs confirmed local information and Scott's approval of its scope.

- **Chapter and Legion leadership in the leadership directory.** The directory supports lodge seats only. Its ten seat keys are fixed in `src/lib/leadership/model.ts`, `leadership.yaml` and the `leaderSlot` rule in `firestore.rules`, and seats render under **Board of Officers** or **Lodge operations**. Separate Women of the Moose (Senior Regent, Secretary, Treasurer, Junior Past Regent) and Moose Legion groups would need new seat keys, a new section key per unit, rules and emulator tests for the new seats, and a section that stays hidden until it has a published entry. Chapter and Legion officers would remain directory entries only: no lodge authority, no website access, and administrator-only editing as today. Wait for an authorized Chapter roster and confirmed Legion officers ([Local information follow-up](docs/editorial/Local-information-follow-up.md)).
- **Lodge, Chapter and Legion meetings on the calendar.** Events can already be linked to the standing Moose Legion Committee (`groupId: moose-legion`), and each event is created individually with its own date. There is no field for the organizing unit, so a Chapter #2230 meeting or a Legion jurisdiction event can be distinguished only by its title and description; it must not use the **Official lodge business** category or be linked to a lodge committee. A small `organizingUnit` field (`lodge`, `chapter`, `legion`) with a calendar label and filter would distinguish them without recurrence. No schedules are inferred: the December 21, 2026 Chapter meeting is a single observation.

#### ChatGPT calendar connector (implemented, awaiting approval to provision)

`services/mcp` lets administrators and event publishers search the calendar and prepare drafts from ChatGPT, with publication left to the website editor. Volunteer search and volunteer drafts use separate scopes. The Cloud Run services and ChatGPT endpoint are provisioned independently of Hosting; a website release does not update MCP. Further IAM, DNS or project changes still need Scott's explicit approval. Details are in [docs/MCP.md](docs/MCP.md). In-chat publication (option B in the [proposal](docs/proposals/chatgpt-mcp-calendar.md)) is not scheduled.

#### Database-backed operational data

Operational records live in Firestore, not git. Do not seed production announcements from this repository.

Confirmed counts and rosters stay out of the repository. Demonstration listings remain labeled, draft-only development fixtures.

Surfaces that wait on later increments:

- Member-submitted volunteer requests and moderator approval
- Waitlists, which stay deferred unless a slice needs them (recurring shifts with independent capacity are milestone 2B, pending review)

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
- Public rosters, organization position/assignment/vacancy screens, grant editors, interest forms beyond the 1A expression-of-interest flow, and inferred appointments or vacancies (until their milestone or deferred backlog item is approved)
- Recording, submitting, or confirming hours with Moose International (see [Permanent boundaries](#permanent-boundaries))
- Scheduled jobs that rewrite announcement status (visibility stays a read-time check; the notification scheduler does not publish or expire announcements)
