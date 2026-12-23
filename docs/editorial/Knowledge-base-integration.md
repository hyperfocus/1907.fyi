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
- The printable-reference-guide draft remains unpublished until its separate editorial batch is ready.
- No local counts, actual record contents, new local procedures, election content, member names, or schedule changes have been introduced. Keep the existing meeting schedule component and source policy.

## Verification and follow-up

Sources: the August 1, 2025 General Laws, the two effective May 1, 2021 meeting agenda PDFs (official links checked; scanned project copies reviewed via OCR), the February 2023 Administrator’s Manual, the linked Officers’ & Committeemen’s Handbook and the official Robert’s Rules FAQ. Scope includes §§35.3, 36.10, 42.1–42.10 as applicable; each article specifies the relevant sections and printed pages. §42.8 controls the older agenda’s potentially ambiguous wording about immediate consideration of New Business.

The editorial files were statically checked for valid front matter, dates, source URLs and internal routes. Cursor must run project checks, lint, unit tests, rules, browser verification, configured/unconfigured builds and link checks at integration. No code or tests were changed on this branch.
