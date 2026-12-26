# Local information follow-up

Internal editorial inventory. This file lives in `docs/` and is not published.

1907.fyi publishes useful information, not its internal research backlog. This file holds the few local facts that are still genuinely outstanding, plus the local context editors already have, so nobody asks for it again. Before adding an item, check the published site, `docs/`, the cited sources and the established context below.

Last reviewed: 26 December 2026 (incorporation and corporate records).

## Established local context

These points are settled. Do not request them again or reopen accurate pages that reflect them. Not every point needs to be published; some exist to guide editorial and engineering decisions.

| Subject | Established context | How the site uses it |
| --- | --- | --- |
| Trustees | Lacey Moose Lodge #1907 has three Trustees. The 1978 certificate’s clause Fourth documents the three founding Trustees and their initial staggered one-, two- and three-year terms. | Officer duties, quorum, Loss Prevention and the organization chart lead with the three-Trustee rules. The current three-year staggered terms come from General Laws §33.1, not from an assumption about a current officeholder. |
| Corporate records | New Jersey corporation no. 100063758; original 1978 certificate and 2025 and 2026 annual reports, reviewed December 26, 2026. | Historical facts and corporate roles in the lodge history guide. Do not publish original scans or unredacted transcriptions, residential addresses, signatures or annual-report personal data. |
| Governing rules and local policies | Lacey has not implemented or written separate local bylaws, rules, policies or procedures. Moose International is the governing source for fraternal rules. The incorporation certificate is separate from bylaws and does not replace them. | Do not imply locally authored rules, repeatedly request them or publish caveats about their absence. Describe the applicable Moose International rules directly, including where they allocate authority to lodge officers or the membership. Do not invent decisions, procedures or exemptions. Preserve established local operational facts. |
| Membership meetings | The schedule is already documented on the site (`MembershipMeetingSchedule`). | Keep it as is; do not duplicate it or reopen it. |
| Written New Business | Open to members, under the procedure in the General Laws. | `/meetings/written-new-business/` explains the process from Moose International documents and keeps the template. No invented deadline, address, email or recipient. |
| Social Quarters | Governed by Moose International’s *Rules and Regulations for Private Social Quarters Operation* (revised August 2025). | `/learn/social-quarters/` and the `social-quarters-rules` resource. Rules 9, 13 and 14 leave minors, hours and dress code to the Board of Officers; do not invent the Board’s choices. |
| Kitchen | No regular food service at present, but the kitchen is not closed; food is prepared for special events. There is no current kitchen operating policy. The goal is regular, sustainable kitchen operations. | Published only as far as the proposed Kitchen Committee needs it. Never imply the kitchen is inaccessible or that food preparation is prohibited. |
| Proposed Kitchen Committee | An actual local initiative, not yet established, with no chair. | Startup guide, labeled **Proposed initiative**, with proposed responsibilities distinct from delegated authority. |
| Technology support and community volunteer coordination | Actual local initiatives. | Startup guide, **Proposed initiative**. The volunteer board, skills profile and committee interest are website tools, not lodge authorization. |
| Committees | The Financial Review Committee is the only committee identified so far. | Not published as “the only committee”; that would imply others do not exist. |

## Still outstanding

1. **Leadership directory.** The supplied roster lives in the administrator-managed entries (`organizationLeaders`, published to `organizationPublicLeaders`); the static roster in `src/content/organization/leadership-roster.yaml` is retired and empty (see [ORGANIZATION.md](../ORGANIZATION.md#leadership-directory)). Officer changes and new portraits are made on `/admin/leadership/`, not in git. Trustee term designations have not been assigned to names; do not invent them. Trustee C has no entry, and no vacancy is shown.
2. **Committee leadership and membership.** To be provided, starting with the Financial Review Committee. Rosters stay out of git (operational records only).
3. **Kitchen Committee establishment.** If the lodge establishes the committee, update the startup guide, `/get-involved/committees/`, `/learn/organization/` and the organization chart with the form it takes and its approved duties. Until then it remains a proposal.
4. **Technology and community volunteer initiatives.** If either gains approved aims or a lodge form (committee, activity group or part of a standing committee’s work), describe it as the Kitchen Committee is described.

Do not contact lodge leadership or invent answers to close these items.

## Documentation publication inventory

Updated on the editorial feature branch, December 22, 2026. `draft: false` here marks source-checked content for review; nothing is live until Scott approves integration and release.

- **Completed resources:** `official-forms`, `officer-handbooks`, `training-resources`; ten individual official resource entries accompany those directories (editorial batch 1).
- **Completed articles:** `meeting-agendas`, `meeting-conduct`; new `special-meetings` article (editorial batch 2).
- **New membership guides:** `managing-your-moose-membership`, `membership-changes`, `sponsoring-a-new-member`, `moose-member-benefits` (editorial batch 3). Official services and rules are sufficient; no local policy or additional local information is needed for these guides.
- **Retired drafts:** `committee-meetings` (covered by the Committee Startup Guide, committee templates and Meeting agendas), `member-participation` (covered by the membership-rights article) and `volunteer-opportunities` (covered by the live volunteer board) were removed with their topic entries during integration. None was ever published, so no redirects were needed.
- **Completed printable references:** `printable-reference-guides` is now a source-checked index with seven separately printable articles (editorial batch 4); see integration notes for print layout acceptance and the exact slugs. Existing official Social Quarters rules and committee templates are linked rather than duplicated. No additional local policy information is needed.
- **Final audit:** 47 articles, 19 resource documents and 11 committee profiles were reviewed for publication status and internal references. 74 are marked publication-ready; the three redundant draft articles listed above have been retired. The only published-ready article reference to a draft was corrected. No missing local policy information blocks any of these documents.

The editorial integration notes record the small navigation changes needed to make the new content visible.

## One Moose · 2026-12-23

Moose Charities lists Lacey Chapter #2230 separately from Lodge #1907 in its 2025–26 giving report. The December 21, 2026 meeting at 6:30 PM is a single historical observation. Do not generate recurring events from it.

- Add the Chapter schedule and authorized leadership roster when supplied.
- Confirm the Legion jurisdiction, officers, dues and meeting details separately from the lodge committee schedule.
- Check for reconciliation of the international overview’s six-month or sponsorship language with the 2026 Legion Code §6.1. The article follows the Code.

## Corporate-record source review · 2026-12-26

- Original state document: six-page scan supplied December 26, 2026 (certificate, acknowledgment/filing material and two annual reports); independently compared pp. 1–2 and 5–6 with the supplied transcription, `Lacey_Moose_1907_Corporate_Records_Transcription.docx`. Keep source copies outside git; citations identify the documents and pages rather than inventing public record URLs.
- Certificate clauses First–Fifth establish the original legal name, nonprofit purpose supporting Mooseheart and Moosehaven, location in Lacey Township, founding Trustee terms and original resident agent. The exact day/month of incorporation is not established by the readable certificate; do not infer a lodge institution date from it.
- New Jersey annual reports printed December 17, 2026 show corporation no. 100063758 and filing dates May 28, 2025 and May 15, 2026. They do not establish the current roster, vacancy status, term assignments, tax-exempt status or good standing. Do not use the filed names to update the live leadership directory.
- General Laws, August 2025, §§26.7–26.8 (pp. 43–44), §33.1 (pp. 51–52), §§40.1–40.3 (pp. 69–70) and §46.1 (p. 80), plus the February 2023 Administrator’s Manual, p. 63, supply current fraternal requirements and corporate title guidance. The 1978 certificate’s reference to historical New Jersey Title 15 is not current legal analysis. Do not infer current compliance, later amendments or the existence of an adopted local bylaws document from the supplied state records. The General Laws’ separate bylaws requirement is not waived by the absence of local bylaws.
- Preserve the existing stable Trustee directory seat keys and private operational records. The current assignments of One Year, Two Year and Three Year Trustee positions remain unestablished. This editorial batch makes no roster, authorization, or operational changes.
