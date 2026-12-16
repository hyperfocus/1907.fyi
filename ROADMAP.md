# Roadmap

The public site is a foundation: navigation, publishing rules, search, and an installable app shell. It does not yet hold verified lodge operations. That is intentional.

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
- Turn on classic Firebase Hosting when the project ID is provided. Follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): replace `set-firebase-project-id`, add the GitHub variable and service-account secret, then let merges to `main` deploy. Attach `https://1907.fyi` in the Firebase console. Do not store credentials in the repository. Preview channels need the Blaze plan.

## Prepared, not turned on

The calendar and volunteer pages already have a place for these. They need accounts and a place to save data before they can be real. Until then, the screens that mention them must keep saying that nothing was recorded.

- Member-submitted volunteer requests and moderator approval
- Sign-up and cancellation that create a real commitment
- Organizer dashboards backed by live capacity
- Reminders
- Volunteer hour tracking
- Role-based editing for administrators, event publishers, and organizers

Sharing a page and downloading the ICS files work now because they do not store a commitment. The lodge ICS file should stay limited to verified dates.

## Out of scope until the foundation is trusted

- Accounts, member directories, or a database
- Comment threads or voting
- Analytics
- Reproducing copyrighted manuals
- Push notifications
