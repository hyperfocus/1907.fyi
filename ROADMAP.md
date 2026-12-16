# Roadmap

The public site is a foundation: navigation, publishing rules, search, and an installable app shell. Member authentication, Firestore profiles, and the protected `/admin` portal are in place as an administrative foundation. Operational calendar, volunteer, and announcement records still wait on later increments.

**Public browsing stays available without authentication.** Sign-in is required only for write actions (when those land) and for `/admin`.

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
- Finish classic Firebase Hosting go-live for project and site `fyi-7fa4a`. Follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): configure Workload Identity Federation, enable Auth and Firestore, deploy rules after approval, set public web config build secrets, then let merges to `main` deploy. Attach `https://1907.fyi` in the Firebase console. Do not store service-account keys in the repository. Stay on Spark unless quotas force a documented Blaze upgrade.

## Planned increments

### Done in the member-experience foundation

1. **Public site stays open** — educational pages, search, resources, and published listings remain readable while signed out.
2. **Firebase Authentication and Firestore foundation** — Google sign-in, persistent sessions, version-controlled rules and indexes, minimal `users/{uid}` profiles. Classic Firebase Hosting still serves the static shell.
3. **Role-based authorization** — roles map through `src/lib/access.ts` (`member`, `volunteer-organizer`, `event-publisher`, `administrator`). New accounts are members only. Elevation is bootstrap/admin only, never self-service.
4. **Protected `/admin`** — role-aware navigation with placeholders for calendar, volunteers, announcements, and users. Unauthenticated visitors are refused in the UI; data access is refused by security rules.
5. **PWA install banner** — branded, dismissible; native Android prompt and iOS instructions; suppressed when already installed.

### Still ahead

#### Database-backed operational data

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

#### Source-controlled Markdown for educational and governance content

Verified educational articles, meeting and election explainers, resource descriptions, and site-editorial pages remain Markdown in `src/content/`, validated by `src/lib/schemas.ts`, and reviewed through pull requests. They are not rewritten into Firestore. Operational notices that change often may live in Firestore; lasting governance text stays in git.

## Design constraints

- Keep the two content planes separate: Markdown for verified educational and governance text; Firestore for operational coordination.
- Feed reusable UI through plain TypeScript shapes in `src/lib/calendar.ts`, `src/lib/coordination.ts`, and `src/lib/access.ts`.
- Enforce authorization in Firestore security rules, not merely by hiding controls.
- Do not cache `/account/`, `/admin/`, credentials, or private records through the service worker.
- No permanent service-account key files. Prefer Application Default Credentials or Workload Identity Federation.
- Remain on Spark unless a documented quota or product requirement mandates Blaze.

## Out of scope until a dedicated increment says otherwise

- A Moose membership directory or copying lodge membership rolls
- Comment threads or voting
- Analytics
- Reproducing copyrighted manuals
- Push notifications
- Self-service privilege elevation
