# Production content audit — December 24, 2026

## Publication inventory

49 educational and site-policy articles, 23 resources and 11 standing committee profiles were reviewed for publication status. All were explicitly marked publication-ready (`draft: false`); there are no draft instructional articles or reference resources left to publish. The 23 resources have external URLs, source metadata and verification dates. Short resource pages are link-and-context references rather than unfinished articles. This check is a repository inventory, not a new verification of every external source or a review of private Firestore records.

Keep the 11 downloadable committee templates and seven printable quick-reference guides. They are completed tools intended for members to fill in, not placeholder articles. Keep the five unpublished event, announcement and volunteer authoring templates as editor/developer examples; never publish them as records.

## Public demonstration inventory

The following files were explicitly marked published despite being demonstration records. Their generated detail routes are included in the production build; the demonstration calendar feed is also generated. They are not actual lodge activities.

| Collection | Files (without .md) |
| --- | --- |
| Calendar | demonstration-officers-listing, demonstration-member-social, demonstration-house-committee |
| Volunteers | demonstration-banner-project, demonstration-cancelled-request, demonstration-facility-check, demonstration-food-drive, demonstration-general-help, demonstration-hall-cleanup, demonstration-kitchen-setup, demonstration-raffle-table |

**Engineering follow-up:** keep these examples as development/test fixtures only, not as public content. Remove demonstration listings and demo feed from public navigation, search, sitemap and offline precache. Handle obsolete URLs safely. Retain real scheduled events and live Firestore opportunities and meaningful empty states. Do not replace examples with invented events or seed real-looking commitments. Verify against existing calendar/volunteer tests and the Firebase emulator.

## Other site copy and navigation follow-up

- The calendar page currently promotes two static `.ics` files and says reminders are not sent. The live calendar and configured notification preferences already exist. Review actual subscription behavior and accurately explain the feed's scope; do not advertise a static feed as a live subscription. Remove the demonstration feed from member-facing screens.
- Review lingering demo descriptions on the volunteer board, calendar, search descriptions and detail routes after removing demonstration records. Avoid replacing them with explanatory filler.
- The current homepage Spotlight selects editorial guides; an independent static announcement appears in Updates history. The registry announcement is valuable now. Use the existing pinned-announcements mechanism or extend Spotlight to support a single reviewed website update without duplicating it. Keep the board roles and neutral election-communication guide easy to find. Do not send push notifications automatically.
- A new independent update and revised website guidance explain the Volunteer Skills Registry and renewed opt-in consent. The corrections article now points to the existing support mailbox.

## Resolution

- The 11 demonstration records are `draft: true` development fixtures. The schema now rejects a published demonstration, the demonstration feed route is removed, `firebase.json` redirects retired demonstration URLs, service worker `CACHE_VERSION` v5 clears cached demonstration pages, and `scripts/validate-links.mjs` fails a build that publishes demonstration routes, links or sitemap entries.
- The volunteer board, calendar and homepage show short empty states that point to the calendar, the volunteer board and Share Your Skills.
- The calendar page explains per-event **Download ICS**, commitment downloads in My 1907, and reminder times becoming alarms in downloaded files. It no longer advertises a static feed as a subscription. `/calendar/lodge.ics` remains available with its scope stated in the file.
- Spotlight accepts one reviewed website update. The Volunteer Skills Registry announcement is featured after Board roles and duties and Discussing lodge elections; Understanding One Moose moved to Previously featured. Featuring sends no notification.

## Real data rather than placeholders

There is no need to invent or publish a lodge policy to close a gap. Continue using the established context in [Local-information-follow-up.md](Local-information-follow-up.md).

- Publish real volunteer opportunities when the organizer has a verified activity, date and role. Do not turn the kitchen setup, repairs or food drive demonstrations into commitments.
- Add real Chapter and Legion calendar dates and separately grouped leadership when supplied, without inferring a recurrence or inventing officeholders. Actual local initiatives and the approved leadership roster already have useful editorial treatment.
- Committee chair and roster information can be incorporated when supplied to the appropriate authorized system. Missing public personal information is not a vacant role.
- Keep the 2021 community service article as attributed history; publish new community news only from a real event.

**Editorial follow-up:** A new completed guide, `local-volunteer-initiatives`, describes Lacey's proposed Kitchen Committee, technology support, community volunteer coordination and practical ways to share skills and join actual activities. It replaces the informational gap left by the removed demonstrations without creating any volunteer listings. See [Financial-oversight-integration.md](Financial-oversight-integration.md) for the application discoverability follow-up.
