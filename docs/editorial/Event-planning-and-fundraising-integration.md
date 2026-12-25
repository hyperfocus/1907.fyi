# Consolidated editorial integration — six completed guides

December 24, 2026. This branch contains the completed event planning, fundraising, community service, charitable mission, member concerns and terminology batches. These are substantive published-ready educational articles, not placeholders. Existing articles and committee profiles have been linked to the new guides, and the volunteer-hours guide has been updated with current Heart of the Community reporting sources.

## One application integration for Cursor

Continue on `feature/editorial-event-planning-fundraising` after the CI/CD correction is merged. Read AGENTS.md, CONTRIBUTING.md and the architecture documentation. Bring latest main into this branch, preserving the editorial commits. Use one PR into main, not separate PRs per editorial batch. Do not deploy or merge without Scott's approval.

Add all six new articles to the existing `learningTopics` and `learningTopicGroups` in `src/lib/site.ts`:

| Slug | Title | Existing group | Placement |
| --- | --- | --- | --- |
| moose-glossary | Moose terms and definitions | Membership | Near new-member orientation and Understanding One Moose |
| moose-charities-and-mission | Moose Charities, Mooseheart and Moosehaven | Membership | Near member benefits and recognition |
| raising-member-concerns | Raising and resolving member concerns | Meetings & participation | Near Written New Business and membership participation |
| planning-lodge-events | Planning a lodge event | Committee & officer guidance | After committee templates |
| organizing-community-service | Organizing a community service project | Committee & officer guidance | Near planning a lodge event; also discoverable from Get Involved |
| lodge-fundraising | Planning and accounting for a lodge fundraiser | Lodge finances & oversight | After the existing financial guides |

Keep the existing navigation hierarchy. Make the community service guide discoverable through the existing Get Involved and Ways to Help experience; verify existing crosslinks from the Heart of the Community and Moose Charities committee profiles, orientation, One Moose, FAQ, member rights, volunteer hours, community service and event planning render appropriately. Ensure all six guides are included in existing search, article listings, related-content links and print treatment. Tables should be accessible and legible on narrow screens, dark mode and print without introducing horizontal page overflow.

Preserve the editorial source distinctions and linked official documents. The update to volunteer hours distinguishes personal time entry, official quarterly lodge reports, and 1907.fyi attendance. Do not build a duplicate hours registry or change acceptance, official report eligibility, access rules, public/private settings or posting policies.

## Placeholder and unfinished-content cleanup

A Dec. 24 audit checked the live homepage, Learn, Resources, Get Involved, volunteer board, Calendar and Our Lodge/leadership directory, and all static article, resource, announcement, event, committee and volunteer files on this branch. All current public topic slugs resolve to substantive articles; all existing Resource Center documents are published. The published leadership directory renders actual names and photos. Do not replace a confirmed vacancy or optional biography/photo with invented data.

The following are **old test/demo records, not real lodge activities**. They are draft and excluded from production today, but the user wants them out of the application content collections altogether. Move examples needed by tests to a test-only fixture directory outside `src/content`, or remove obsolete examples entirely. Keep useful authoring templates under the existing `content-templates/` area, outside production content. Do not remove legitimate downloadable committee planning templates.

| Collection | Legacy files to retire from application content |
| --- | --- |
| Announcements | `template-lodge-announcement.md` |
| Events | All three `demonstration-*.md` and all three `template-*.md` files |
| Volunteers | All eight `demonstration-*.md` files and `template-volunteer-opportunity.md` |

Sixteen records total. Preserve redirect compatibility for former demonstration URLs. Update `tests/demonstration-fixtures.test.ts`, `tests/content-integrity.test.ts`, any browser tests or CI scripts that rely on fixtures or non-empty collections, and fixture-loading utilities deliberately: exercise draft/publication filtering with isolated test data, not fake user-facing listings. Do not weaken test coverage or publish dummy records in preview/search/sitemap. Remove obsolete sample-only cards, demo-only routes/forms and the `TopicList` fallback displaying “Not yet published” in development (retain author access to genuine drafts through nonpublic development tooling, not public navigation). Audit references before deleting dead code. Genuine publication controls, actual data, safe empty-state messages, and form-input hints are not placeholders.

Live UI findings:
- Calendar showed “Loaded 1 live occurrence from Firestore (1 event, 0 volunteer). Drafts stay private.” Replace developer-oriented public diagnostics with plain member language, maintaining accessible loading/error status. Remove “Lodge dates appear here when they are posted” if redundant with the actual state.
- Calendar does not display the already-documented regular membership meeting schedule alongside published events. Reuse the exact existing homepage schedule as an informational schedule and link to meeting details: first Tuesday at 7 p.m.; third Tuesday immediately following the Board meeting that begins at 7 p.m. Do not invent a third-Tuesday membership start time, generate fake calendar records, infer Chapter/Legion dates, or overwrite live calendar records. Distinguish the known regular pattern from specific published occurrences.
- Volunteer board correctly says no live opportunities are posted and provides Ways to Help and Share Your Skills links. Retain this actionable empty state; do not invent actual requests. Replace “Members can’t post requests for help on this website yet” with a durable statement of the authorized-organizer workflow, without promising future functionality.
- The home Upcoming area currently shows generic links when no future events are posted. Hide redundant filler when empty, or provide an accurate no-upcoming-events status with the calendar link. Do not manufacture upcoming events.
- Resource Center's general explanation of bylaws, the certificate, and kitchen policies is sourced educational material, not a local document placeholder. Do not add a local bylaws document or kitchen policy; there is no current local policy to publish. Keep the expressly proposed Kitchen Committee guide as substantive recommended practice.

Two real Resource Center references have been added from official sources: `heart-of-the-community-reporting` (forms) and `fraternal-recognition-program` (training). Verify they appear automatically in their established categories and search, including crosslinks from the new guides and the official forms directory. Do not create other empty resource categories or publications.

## Publication and editorial boundaries

- All six articles have real content, sources and verification dates. Preserve the article slugs, governed distinctions and existing election safeguards. No candidate information or election features.
- No new local rules, actual activities, expenses, fundraiser results, charitable payments or announcements have been asserted. Example projects are expressly examples, not actual scheduled events.
- No new UI flows, collections, roles, calendars, signup records, dummy activities, forms, or notifications are required. Do not create an additional public complaint system or charitable payment system.
- Local lodge history is deliberately excluded: no sufficiently sourced local historical narrative is available. No history route, menu item, empty article, draft-only page or coming-soon notice. Do not infer a founding year from lodge number 1907. Preserve existing sourced historical community-service material.
- Never add a public placeholder for information that is not available. A future actual history article requires authentic historical materials such as a charter, anniversary records or contemporaneous publications.

## Source updates and review

The event and fundraising guides use the August 2025 General Laws, 2023 Administrator's Manual, Officers’ & Committeemen’s Handbook, April 2024 event planning matrix, the official event dispensation forms and New Jersey's Legalized Games of Chance Control Commission. Older handbook language is not treated as blanket approval for recurring public fundraisers.

The community service guide and revised volunteer-hours guide use Moose International's December 2026 Heart of the Community Grade Tip Sheet and August 6, 2025 official communication (dispensation documentation for report credit and specified direct monetary donation exception). The reporting rules are not generalized into individual recognition eligibility rules. The charitable mission guide links to the actual Moose Charities, Mooseheart and Moosehaven organizations. The member-concerns guide distinguishes routine questions, proposals, records inspection, decorum and confidential formal disciplinary processes. The glossary refers members to the underlying guides and official organizational documents.

## Validation and review

Start with targeted content and navigation checks, including all article frontmatter, routes, related links, labels, common search terms, and mobile/desktop/light/dark/print presentation. Run `npm run check`, `npm run lint`, `npm test`, `npm run build` and `npm run test:links` once against the final integration state, using the corrected pipeline and the established workflow for authoritative Firebase Hosting verification; avoid duplicate validation cycles. Ensure the eventual PR directly into main runs authoritative hosting verification rather than standalone PR CI. Resolve failures without removing safeguards or weakening tests. Report changes and results, and leave the PR open for Scott's review.
