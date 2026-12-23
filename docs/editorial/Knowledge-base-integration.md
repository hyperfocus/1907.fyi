# Knowledge base editorial integration

Internal handoff for Cursor. Editorial branch only. Scott retains publication approval; do not merge or deploy without approval. Bring only the editorial commits into the current `develop` after the active PR finishes; preserve any intervening code or content changes.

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
