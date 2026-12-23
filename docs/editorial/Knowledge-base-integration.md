# Knowledge base editorial integration

Internal handoff for Cursor. Editorial branch only. Scott retains publication approval; do not merge or deploy without approval. This is the consolidated handoff for all five editorial batches. Integrate into the current `develop` on a new integration branch after any active feature work finishes; preserve any intervening code or content changes.

## Final integration checklist (batch 5)

### Preserve current application work

- Editorial branch: `feature/editorial-knowledge-base`, originally based on `develop` at `8e89bf10971b6c5a9dd3b1e34d252fa6b5a2cfc5`. The next four editorial commits are `50178cc121f81481147a5a112fc5417ae23266cb`, `a80d155aed3d05be4bd9c3955689f0af1b8b7a58`, `0bd4b2f992f91f90edc3fe32834ac823c8d4d39b` and `58373d2916721d1cfb683348b22686a7161b000b`; batch 5 is the final editorial commit on this branch. Apply only the editorial changes. Resolve conflicts without overwriting newer application work.
- At review time the newer `develop` head was `ff7f4955c0c8717eb1d883d3603aee469f261170`; its navigation work is already integrated there. Preserve Home, Calendar, Learn, Get Involved and More on mobile; retain Announcements at `/updates/`; preserve the three Get Involved entry cards and current meeting schedule. The batch 5 revision of `how-to-use-this-site.md` deliberately incorporates those changes as well as new editorial links. If the navigation changes again before integration, adapt the descriptive copy to match the implemented UI.
- Keep the approved branding, auth/privacy, local meeting schedule, committee and volunteer functionality. Do not change election publication policy, production data, membership statuses, attendance records, or Moose International services.

### Member-first navigation and discoverability

- Learning Center: keep its existing orientation entry; group the lengthy guide list into clear themes such as Membership, Meetings & participation, Committee & officer guidance, and Site help & printable references. Use existing routes; do not add additional primary navigation. Add the four batch 3 membership topics to `learningTopics` (see exact titles and summaries below) and expose “Manage my membership / renew dues” and “Printable reference guides” in the practical questions or equivalent short entry points. The seven quick references are reachable through their hub and canonical articles; they need not be separate top-level cards.
- Meetings: add `special-meetings` and rename the existing `meeting-minutes` displayed topic to reflect both non-confidential records and minutes. Keep URLs and put the first meeting, Written New Business and quorum guides where members can find them quickly. Do not duplicate the existing schedule.
- Get Involved: retain the three primary cards on current develop: Committees, Volunteer Opportunities and Share Your Skills. Use the real volunteer board at `/volunteer/`. Keep the actual proposed Kitchen Committee visible within the existing committee/startup guides; distinguish proposals from established committees/assignments. Link to official volunteer-hour guidance without moving the reporting flow into My 1907.
- Resource Center: group the 19 existing publication-ready resource entries under the appropriate categories; keep direct access to the General Laws and Social Quarters rules. Visually distinguish the directory pages (forms, officer handbooks, training resources) from individual documents; avoid showing empty categories or repeated identical cards. Preserve the “Which document covers what?” guide and existing stable links.
- Search: include the published membership and printable guides, special meeting guide and all official resources. No draft placeholders, duplicate routes or private records in search, navigation or sitemap. Mobile and desktop labels must be consistent with current develop.

### Retire, do not publish, three redundant drafts

The only remaining unpublished documentation entries are:

| Draft | Canonical content |
| --- | --- |
| `src/content/articles/committee-meetings.md` | Committee Startup Guide, committee templates, Meeting agendas |
| `src/content/articles/member-participation.md` | Membership Rights and Responsibilities |
| `src/content/articles/volunteer-opportunities.md` | Real volunteer board at `/volunteer/` |

The batch 5 content fix removes the last published related-article reference to the volunteer-opportunities placeholder. Remove the three draft files **and their redundant topic configurations** together on the integration branch after checking references (including featuredSlugs and any tests). If a URL was actually public in a previous release, preserve it via a suitable redirect; do not create redirects merely for internal draft URLs. Replace any remaining direct references with the canonical destination. Do not publish placeholder copy.

### Source labels, print and validation

- The linked Handbook has a 2021 copyright, includes revisions through May 2021, and has “2023” in its filename. Batch 5 regularizes visible Markdown source titles and the Heart of the Community profile. Update the user-facing source title/edition in `src/lib/organization/sources.ts` and any other visible labels to match, retaining the schema/source identifier `handbook-2023`, existing URL, printed page map and citations. Do not rename source IDs.
- Use the batch 4 print acceptance criteria below for the seven quick references. One-page fit remains a browser/print verification task, not a verified editorial claim. Retain source details, authority and verified date on printouts.
- Validate the app on the integration branch: existing content/schema and source-reference tests (including the pinned Written New Business date), lint/type checks, unit tests, configured and unconfigured builds, link checker, browser/mobile navigation, search and print preview. Run the repository's existing GitHub Actions checks; address results rather than adding unnecessary workflows.
- Functional acceptance: from the home page and 320–390 px mobile widths, navigate to the member record/dues guide, meeting schedule, Written New Business, special meeting, records inspection, committee startup, volunteer-hours instructions and printable reference hub. Check that article links, authority labels and printed source links are valid; external official links must remain clearly external and never request Moose credentials on 1907.fyi. Test desktop and mobile. Confirm no draft articles appear publicly and no new local policies or unsupported operational facts appear.
- Open a normal review-ready PR only after the integration is complete and checks have run. Summarize editorial changes, verification results, any conflicts resolved, and the remaining publication decision. Leave merge/deployment to Scott.

### Final editorial audit

Reviewed all 77 Markdown documentation entries (47 articles, 19 resources and 11 standing committee profiles) at the batch 4 head; 74 are marked publication-ready on the editorial branch. Three are redundant drafts as listed above. This is an editorial readiness inventory, not production publication status. The static audit found one published related link to an unpublished placeholder; batch 5 fixes it. Other internal article/resource links, known template routes and related slugs were checked against the repository tree. No local bylaws/policies/procedures were invented or requested. Remaining local operational information is limited to the internal follow-up tracker and is not a prerequisite to integrating these guides.

The source-date correction was confirmed against the supplied official Handbook PDF. Earlier batches checked their official sources; this final pass checked the content inventory, internal navigation, source labels and wording, not every external URL again. Runtime checks, live link checks, actual print renders and deployment remain for Cursor/Scott.

## Batch 1: Official Resource Library

Commit `50178cc121f81481147a5a112fc5417ae23266cb` replaces three resource drafts and adds ten official reference pages. Existing resource categories and URLs were used; group the official documents in the improved Resource Center without unnecessary duplicate cards. Existing source labels that assert a 2023 edition of the Officers’ & Committeemen’s Handbook should be reviewed: the publisher filename contains 2023 but the cover says 2021 and the introductory revision notes include May 2021. Do not rename stable citation identifiers without a deliberate migration.

## Batch 2: Meetings and member participation

- `meeting-agendas` and `meeting-conduct` are complete source-checked articles, replacing their draft placeholders. Preserve their existing URLs.
- `special-meetings` is new in the meetings section; members can find it through the article links and public search once integrated. Add it to the Meetings topic list with title “Special membership meetings” and summary “How to request a special meeting, how notice works, and what business may be considered.”
- `meeting-minutes` now explicitly covers financial records and minutes. Update the displayed topic title/summary to match; retain the existing stable URL `/meetings/meeting-minutes/`.
- The existing first-meeting, Board meeting, parliamentary procedure and membership-rights guides are cross-linked to relevant new content, official resource entries and the record inspection guide.
- The canonical membership-rights and committee startup/agenda guides cover the useful material in the thin unpublished `member-participation` and `committee-meetings` placeholders. Retire the draft entries and redundant topic definitions together during navigation integration, after checking references and relevant tests. Similarly, the active volunteer board supersedes `volunteer-opportunities`; retain no placeholder topic for it.
- The printable-reference-guide draft was subsequently completed in batch 4.
- No local counts, actual record contents, new local procedures, election content, member names, or schedule changes have been introduced. Keep the existing meeting schedule component and source policy.

## Batch 3: Membership management and benefits

Four new published-ready Learning Center articles form a membership group. Add them to the Learning Center topic list in `src/lib/site.ts` (or its successor) and ensure mobile navigation/search reaches them:

| Slug | Title | Display summary |
| --- | --- | --- |
| `managing-your-moose-membership` | Manage your Moose membership | Renew dues, view your card, update your address and access your official account. |
| `membership-changes` | Transfers, reinstatement and life membership | Move or restore membership, preserve service history or obtain life membership. |
| `sponsoring-a-new-member` | Joining the Moose and sponsoring a member | Understand eligibility, sponsorship, applications and enrollment. |
| `moose-member-benefits` | Moose member benefits and rewards | Find official discount programs and Moose Rewards. |

Use `/learn/<slug>/` for each article. Orientation, member rights and the FAQ link to the new guides. Consider a compact **Moose International services** shortcut from the Learning Center and My 1907, leading to the membership guide and its external official service links. Keep My 1907 distinct from the Moose International account. No API, account linkage, official attendance or payment integration is claimed; do not collect Moose credentials or member numbers. Do not duplicate the volunteer-hours guide. Keep rewards/benefit offers and prices on their official program pages.

The General Laws, effective August 1, 2025 (chapters 28–32), and the official Moose International membership, app, benefits and sponsorship pages were checked on December 22, 2026. Official membership-record and QuickPay links resolve to sign-in pages; no authenticated access or payments were attempted. The published articles do not invent local procedures. Lacey uses Moose International's governing rules; local operational facts remain distinct from local governance. No additional local policy documents are required for this batch.

## Batch 4: Printable reference guides

The existing `/learn/printable-reference-guides/` topic is now a published-ready index, replacing its draft. Seven short independently printable Learning Center articles are linked from this index and from their longer canonical guides:

| Slug | Short title | Canonical guide |
| --- | --- | --- |
| `meeting-quick-reference` | Membership meetings and quorum | `general-membership-meetings` |
| `motions-and-voting-quick-reference` | Motions and voting | `motions-and-voting` |
| `written-new-business-quick-reference` | Written New Business | `written-new-business` |
| `records-request-quick-reference` | Request lodge records | `meeting-minutes` |
| `special-meeting-quick-reference` | Special membership meetings | `special-meetings` |
| `volunteer-hours-quick-reference` | Logging volunteer hours | `volunteer-hours` |
| `membership-services-quick-reference` | Moose membership services | `managing-your-moose-membership` |

The index already has an existing Learning Center topic. Keep one entry for the index, not seven extra top-level navigation items; the individual articles should be findable in public search and via their canonical articles. Existing official August 2025 Social Quarters rules and committee templates are linked without duplication. The sources are the August 2025 General Laws, February 2023 Administrator’s Manual, official Robert’s Rules FAQ, official volunteer-hour and recognition program PDFs, and Moose International membership/app pages.

**Print acceptance for Cursor:** all seven articles have been deliberately kept brief and use the standard article renderer. The current print stylesheet expands metadata, full external URLs, authority legends, source cards and related content, so one-page fit is not yet verified. Implement or adapt compact print-only styling scoped to these seven quick references; retain the title, site independence/authority labels, last verified date, relevant citation edition/section/page, complete source URLs and return URL. Suppress duplicate navigation and repeated link lists in print only; preserve access on screen. Test each with US Letter portrait PDF/print preview at readable size, without clipped tables, split rows, unnecessary blank pages, or source truncation. Aim for one page per reference; verify all seven individually and do not claim a one-page guarantee until tested. Do not introduce seven new standalone UI flows or rewrite the editorial summaries unless a verified issue requires it.

The full Written New Business article retains its existing verified date because current tests pin it; only a quick-reference link was added. No changes to schedules, code, templates, elections, or actual local records were made.

## Verification and follow-up

Sources: the August 1, 2025 General Laws, the two effective May 1, 2021 meeting agenda PDFs (official links checked; scanned project copies reviewed via OCR), the February 2023 Administrator’s Manual, the linked Officers’ & Committeemen’s Handbook and the official Robert’s Rules FAQ. Scope includes §§35.3, 36.10, 42.1–42.10 as applicable; each article specifies the relevant sections and printed pages. §42.8 controls the older agenda’s potentially ambiguous wording about immediate consideration of New Business.

The editorial files were statically checked for valid front matter, dates, source URLs and internal routes. Cursor must run project checks, lint, unit tests, rules, browser verification, configured/unconfigured builds and link checks at integration. No code or tests were changed on this branch.
