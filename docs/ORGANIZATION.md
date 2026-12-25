# Organization and committee guides

This document covers the educational organization model behind `/get-involved/committees/`, the eleven committee profiles, and `/learn/organization/` (Phase A), the private operational data foundation (Phase B4, [below](#phase-b4-operational-data-foundation)), the first administrative screens for groups and Trustee settings (Phase B5a, [below](#phase-b5a-organization-administration)), the public committee startup and operating toolkit (milestone 4A(ii), [below](#committee-startup-and-operating-toolkit)), and committee sign-ups (milestone 1A, [below](#milestone-1a-committee-sign-ups)). Volunteer associations from C7 shipped with milestone 2A ([below](#c7-volunteer-associations-milestone-2a)). Remaining B5b/B5c, B6, the rest of C7, and D9–D11 work is not implemented. See [Integration points reserved for later phases](#integration-points-reserved-for-later-phases).

## Decision

**Educational definitions live in git. Local facts live in private Firestore records that nothing publishes yet.**

- What the General Laws and the handbook say about committees, offices and their relationships is static, reviewed content. It is the same for every lodge, so it ships in the build and works signed out and offline.
- Local facts (who chairs a committee at Lacey, recruitment, recognized local groups, assignments) are operational data. Phase B4 adds private, audited Firestore collections for them, switched off by default. No public page reads them; milestone 1A adds a separate minimal public display that exists only for approved groups, and the repository seeds no records. Pages still render the fixed “this site does not publish rosters” state.
- Every statement carries a **basis** (`general-laws`, `handbook`, `editorial`) and its own **citations**. The basis decides the visible label, so handbook guidance and editorial ideas can never render as requirements. The `requirements` field of a committee accepts only General Laws statements.
- Citations are checked at build time against a page map built from the official PDFs (`src/lib/organization/sources.ts`). A wrong page, an unknown section, or a handbook page outside the reviewed chapter fails the build.
- Both Trustee structures in General Laws §33.1 are first-class variants (`three-trustees`, `one-trustee`). Nothing assumes which one Lacey uses.
- Relationships are a separate data file. A link exists only when a source states it. Shared subject matter is never a relationship.

## Files

| Path | Contents |
| --- | --- |
| `src/content/committees/<id>.md` | One profile per standing committee. The file name is the committee id. Front matter only. |
| `src/content/organization/roles.yaml` | Bodies, offices and special committees: the membership, the Board, each officer, appointed officers, the standing-committee group, the Moose of the Year Committee and the local-groups placeholder. |
| `src/content/organization/relationships.yaml` | Authority and reporting links. Each one has a label for both ends, a basis, citations, and an optional Trustee model. |
| `src/lib/organization/types.ts` | Committee ids in §35.5 order, Trustee models, interests, statement bases, relationship types, and the reserved `LocalCommitteeInformation` shape. |
| `src/lib/organization/sources.ts` | Source registry, verified section-to-page map, citation validation and formatting. |
| `src/lib/organization/graph.ts` | Pure helpers: building the graph, endpoint checks, chart connectors and chips, citation links, and the Sources list. Tests import this file. |
| `src/lib/organization/model.ts` | Astro collection loaders (`getCommittees`, `getCommittee`, `getOrganization`). Drafts are dropped in production through `isVisible()`. |
| `src/lib/schemas.ts` | `committeeSchema`, `organizationRoleSchema`, `organizationRelationshipSchema`, `statementSchema`, `citationSchema`. |
| `src/components/organization/` | `CommitteeDirectory`, `CommitteeCard`, `StatementList`, `BasisLabel`, `Citations`, `OrganizationExplorer`, `OrganizationChart`, `ChartNode`, `OrganizationDirectory`. |

## Routes

| URL | Route file | Notes |
| --- | --- | --- |
| `/get-involved/committees/` | `src/pages/get-involved/committees/index.astro` | Renders the `committees` article with the searchable directory in the article’s `lead` slot. |
| `/get-involved/committees/<id>/` | `src/pages/get-involved/committees/[slug].astro` | Eleven profiles. Previous and next follow the display order. |
| `/learn/organization/` | `src/pages/learn/organization/index.astro` | Renders the `organization` article with the chart and directory in the `lead` slot. |

The generic section routes skip these two article slugs (`dedicatedArticleRoutes` in `src/lib/content.ts`), so exactly one route owns each URL. `ArticlePage` and `DocumentLayout` accept a `lead` slot for interactive content that should sit outside the prose column. They no longer special-case slugs.

Committee profiles are also in the fallback search list (`getSearchDocuments`, kind “Committee”) and in the saved-items catalog (source id `committee-<id>`). Pagefind indexes them because they render inside `<main data-pagefind-body>`.

## How the chart shows relationships

The chart has four tiers: membership, Board, then appointed officers next to standing committees, then special committees. Each relationship appears in exactly one of three ways:

1. **A connector line** between tiers (`chartConnectors` in `graph.ts`), for example “Elects the officers…”.
2. **Containment**: officers drawn inside the Board panel stand for the `serves-on` links to the Board. The committees panel header states the President’s membership and reporting rights.
3. **A chip** inside a node for links a line cannot reach, for example “Includes Chaplain” on Financial Review and “Chaired by Trustees · One Trustee” on Loss Prevention.

A unit test fails if a relationship has none of the three. A browser test checks that each relationship also appears in the directory at both ends. “Trace a role” highlights the connected nodes and lists the connections in a live region. The Trustee switch hides rules for the other structure. Without JavaScript, both structures and every connection stay visible.

## Editing rules

- Open the cited page in the official PDF before adding or changing a statement. General Laws PDF page = printed page + 5. Handbook PDF page = printed page.
- To cite a General Laws section that is not yet in `generalLawsSectionPages`, add it with the printed page range you checked. Do not widen a range to make a citation pass.
- One statement, one authority. A statement labeled `general-laws` may cite only the General Laws, and one labeled `handbook` only the handbook; the schema rejects anything else. When a General Laws rule and handbook guidance cover the same point, write two statements.
- Use `general-laws` only for text the General Laws state. Use `handbook` for the Officers' & Committeemen's Handbook (2021 edition; source id `handbook-2023` after its filename). Use `editorial` for ideas from this site; those need no citation.
- Add a relationship only when a source states it, and cite that source. Use `model` when the rule depends on the Trustee structure.
- Never add names, current assignments, vacancies, recruitment status, local groups, nominations or election material to git. Those are operational records (Phase B4) and stay private. `local-groups` stays “None are listed” until a local committee or initiative has documented authorization and Scott approves publishing it.
- Related articles must be published. Do not link drafts.

## Source review

Reviewed 2026-12-18 by the 1907.fyi editors (automated contributor), against:

- *The General Laws, effective August 1, 2025* — <https://www.mooseintl.org/wp-content/uploads/2025/07/Aug-2025-General-Laws.pdf>
- *Officers’ & Committeemen’s Handbook* (2023 file), “Committees and Activities,” printed pp. 25–39 — <https://www.mooseintl.org/wp-content/uploads/2021/06/2023-Officer-Committeemen-Handbook.pdf>

| Committee | General Laws | Handbook |
| --- | --- | --- |
| Membership | §35.5 p. 59 | pp. 26–28 |
| Application Review | §28.3–28.4 p. 47, §35.5 p. 59, §42.2 p. 72 | pp. 28–29 |
| Financial Review | §35.5 p. 59, §35.7 p. 60, §39.1 pp. 68–69 | p. 29 |
| Moose Charities | §35.5 p. 59, §43.3 p. 75 | pp. 26, 30 |
| Activities | §35.5 p. 59, §43.3 p. 75 | pp. 31–32 |
| Heart of the Community | §35.5 p. 59, §43.3 p. 75 | pp. 33–34 |
| Communications | §35.5 p. 59, §46.11 p. 83 | pp. 26, 35–36 |
| Moose Legion | §35.5 p. 59, §43.3 p. 75 | p. 36 |
| Loss Prevention | §35.5 p. 59, §40.3 p. 70 | p. 37 |
| Government Relations | §35.5 p. 59, §46.12 pp. 83–84 | pp. 26, 37 |
| Ritual | §35.5 p. 59 | p. 38 |

Officers and the Board cite §§33.1, 34.1–34.3, 35.1–35.2, 35.4, 36.1, 36.3, 36.10, 37.1, 38.1, 39.1–39.2, 40.1–40.3, 41.1–41.5 and 42.1–42.2. Special committees cite §34.3 and handbook p. 39.

### Where the sources differ

The General Laws control. Each difference is shown on the affected profile.

| Topic | Handbook | General Laws | Shown as |
| --- | --- | --- | --- |
| Rejecting an applicant | The committee “has exclusive power to reject” and rejects by majority vote (pp. 28–29). | The President or presiding officer declares the rejection after an unfavorable report. The Board receives the report without voting (§28.3 p. 47, §42.2 p. 72). | General Laws rule, with the difference noted. |
| Financial Review timing | Documents in time to finish before the first monthly membership meeting (p. 29). | Within ten days of the close of the prior month’s business, reported at the next general membership meeting (§35.7 p. 60). | General Laws rule, with the difference noted. |
| Loss Prevention inspections | Regular inspections and an annual form (p. 37). | Monthly inspections (§40.3 p. 70). | Monthly requirement, with the difference noted. |
| Committee reports | Every committee reports regularly to the Board and lodge (p. 26). | The President *may* require reports from all committees except the Fellowship Committee, which is not a standing committee (§35.5 p. 59). | Both shown, each with its own label. The handbook statement is not presented as a requirement. |
| Heart of the Community reporting | Quarterly reports filed with Moose International and graded (p. 34, 2023). | Not addressed in the cited sections. | Handbook guidance, with a note to confirm current instructions with the lodge. |
| Moose Legion committee officers | Assistant Secretary and Vice-Chairman (p. 36). | Not addressed in the cited sections. | Handbook guidance, with a note to confirm the current Moose Legion Code of Rules. |

### Corrections to the preliminary implementation

The preliminary commits (172beda, b95305f) described Government Relations as coordinating “with the wider association,” which the handbook does not say. They also phrased the President’s committee membership loosely, and described Ritual as only enrollment rehearsal. The profiles now follow the cited text.

### Held back

- **Sign-up sheet observation.** Scott reported eight committee sign-up sheets at the lodge. That is a local observation awaiting a dated check, so no “on the lodge sheet” flag or filter is published. The missing flag says nothing about availability.
- **Nominating and election committees** (handbook p. 39) are not described, under the permanent election editorial policy.
- **Lacey bylaws, Trustee structure and local groups** are not stated anywhere.

## Committee startup and operating toolkit

Milestone 4A(ii) in [ROADMAP.md](../ROADMAP.md). Static, public and educational: no Firestore, no account, no new dependency, and no service-worker change.

### Files and routes

| URL | Source | Notes |
| --- | --- | --- |
| `/learn/committee-startup-guide/` | `src/content/articles/committee-startup-guide.md`, route `src/pages/learn/committee-startup-guide/index.astro` | Ten steps. The `appendix` slot of `ArticlePage` renders `CommitteeStartupExamples` (all eleven committees) after the body and before labels and sources. |
| `/learn/committee-authority/` | `src/content/articles/committee-authority.md` (generic learning route) | Six kinds of decisions, each paragraph labeled. |
| `/learn/committee-templates/` | `src/content/articles/committee-templates.md`, route `src/pages/learn/committee-templates/index.astro` | `TemplateLibrary` in the `lead` slot. |
| `/learn/committee-templates/<slug>/` | `src/pages/learn/committee-templates/[template].astro` | `TemplateDocument` plus `TemplateDownloads`. Saved-item id `committee-template-<slug>`, registered in the My 1907 catalog. |
| `/learn/committee-templates/print/` | `src/pages/learn/committee-templates/print.astro` | All eleven; each starts a new printed page. |
| `/learn/committee-templates/files/<slug>.rtf` and `.txt` | `src/pages/learn/committee-templates/files/[file].ts` | Built at build time from `src/lib/toolkit/render.ts`. RTF is ASCII with `\uN?` escapes. Text uses CRLF line endings. |

- Template content lives once in `src/lib/toolkit/templates.ts` (`committeeTemplates`, `toolkitHrefs`, `templateNotice`, `recordsNotice`). Pages, downloads and tests all read it. Field blocks are `fields`, `checklist`, `prompts`, `table` and `note`.
- Each committee profile has an optional `startup` list (at most three editorial first steps). Only the startup guide shows it, with the “Suggested practice” label next to two cited responsibilities from the same profile. Statement labels read “General Laws”, “Official guidance (Handbook)” and “Suggested practice”, the same labels the Committee Startup Guide’s source key explains (`src/lib/organization/types.ts`, `src/components/SourceKey.astro`).
- Contextual links: the Learning Center topic list and “Start with a question,” the committees and organization articles, a “Starting or leading this committee” box on every profile (linking to `#example-<id>`), the chair article, the Written New Business article, the organizer dashboard and `/admin/organization/`. Those last two are static links only and read no data.
- `committee-leadership` stays the short chair overview. Its planning list, report outline and handoff advice now point to the guide and templates instead of repeating them.

### Source review

Reviewed 2026-12-20 against the official PDFs, including page images where text extraction was unclear:

| Source | Used for |
| --- | --- |
| General Laws (Aug 2025) §35.1 p. 58, §35.5 p. 59 | President appoints chairs and establishes the standing committees; President’s committee membership (not Financial Review; Moose Legion only as an active Legionnaire) and reports |
| §35.7 p. 60, §40.3 p. 70 | Financial Review membership (no other elected officer); a Trustee chairs Loss Prevention |
| §42.2 p. 72, §42.3 pp. 72–73 | Board decisions bind the lodge only when it concurs; special meetings (call, seven days’ notice, only noticed business) |
| §42.8 p. 74 | Written new business goes to the Board of Officers first, which reports at the next regular meeting |
| §43.3 p. 75 | Committee funds to the Administrator; no checking account, and no savings account, without the Chief Compliance Officer; committee savings withdrawals need lodge approval but no dispensation |
| §43.4 pp. 75–76 | Expenditures by official check (immediate reimbursement-check exception); membership approval and dispensation for contracts and leases; membership approval only for purchases under $10,000; special meeting and dispensation for the other listed transactions; refinancing exception; exactly $10,000 not addressed |
| §46.11 p. 83, §46.12 pp. 83–84 | Publication permits; political-use prohibitions (political purposes, fundraisers and rallies, not ordinary lodge fundraising) |
| §46.16–46.17 p. 85 | Activity groups: lodge-authorized, Board-supervised; Board **and** membership approval for functions, fundraisers and obligations |
| Handbook (2023) pp. 25–26 | Direction from leadership; plan, approve, implement; authority limited to what is granted; finances through the Administrator; meetings and reports |
| Handbook pp. 39, 41 | Special committees; other special committees and activity groups; no obligation without advance approval |
| Administrator’s Manual (Feb 2023) pp. 64–75 | Committee chapter introduction and one sheet per standing committee |
| Training Requirements (Jan 2023) p. 1 | Lodge Leadership training required of elected officers; fiscal year May 1 – April 30 |

**Where the sources differ** (shown on the guide, each with its own label):

- The handbook says committees report regularly (p. 26); the General Laws say the President *may* require reports (§35.5).
- The handbook asks for plan approval by the officers and the lodge (p. 25); the General Laws state a Board-and-membership rule for activity groups (§46.17) but not for standing committees in the cited sections.
- The Administrator’s Manual says the President chairs a standing committee until a chair is appointed (p. 64). The General Laws do not mention an interim chair, but they bar the President from Financial Review (§§35.5, 35.7), limit Moose Legion to active Legionnaires (§35.5) and name a Trustee as Loss Prevention chair (§40.3). The guide applies the manual only where those rules allow.

**Gaps.** Lacey’s bylaws and approval practice are not available, so the guides say to ask the lodge. Moose University’s Lodge Leadership course content requires a login and was not reviewed. Nominating and Election Committees are excluded under the election editorial policy.

### Editing rules

- A template is a recommendation. Never call one a Moose International form, and never add fields for confidential material, names of applicants, or financial review findings.
- The link validator rejects the capitalized text `Template:` in built HTML (it marks unpublished drafts). Do not use it as a label.
- Actual local initiatives (the proposed Kitchen Committee, technology support and community volunteer coordination) are labeled **Proposed initiative**, never as approved or established. Do not describe any local committee as established, or name a chair, until its authorization is documented and Scott approves publishing it. Do not imply that other local committees do not exist.
- Do not imply that an approved plan or budget replaces the approvals in General Laws §43.4, or that every new decision needs its own motion. Point to the applicable procedure.

## Phase B4: operational data foundation

Phase B4 adds the private data layer for organizational management: contracts, rules, indexes, an adapter and tests. It has no screens, publishes nothing, sends nothing and creates no production data. Scott explicitly authorized it as the next increment after Phase A. A corrective review (evidence integrity, least privilege, position retirement, verification integrity, release controls) revised it before merge; the corrections are folded into this section.

### Principles

- **Website permission is not lodge authority.** A role or grant says who may operate this website. It never appoints anyone, never verifies Moose membership, and never makes a record official. Google sign-in identifies a website account only.
- **Nothing is inferred.** No rule or function creates an appointment, vacancy, committee membership or recognition from silence, a name match, a missing record or a recruitment setting. Every state change is an explicit, audited action by a named website account.
- **Least privilege.** Administrators see everything. Anyone else sees only what a named capability on an active grant for one group allows. Anonymous visitors, members, volunteer organizers and event publishers read nothing. Audit history, vacancies, seat locks and lodge settings stay with administrators.
- **Private by default.** Assignments start `publication: private` and unverified. Account linking (`accountUid`) must stay null until B6.
- **No second copy of governing text.** The eleven standing committee definitions stay in `src/content/committees/`. A Firestore group document for a standing committee holds only local operational configuration keyed to the same id. It cannot carry a name, and its recognition is fixed at `established-by-general-laws`.
- **History is never overwritten.** Deletes are refused on every collection. Terms end; mistakes are voided and superseded by a new record. An ended term may change only its review state, evidence, publication and review date.
- **Approved content never changes silently.** Verification and publication approval are stamped with the record version they apply to. A material change without a fresh administrator review lowers the record to `needs-review` and withdraws the approval.

### Collections

All names are new. Ids are stable lowercase keys that survive renames.

| Path | Holds | Who reads | Who writes |
| --- | --- | --- | --- |
| `organizationSettings/control` | `enabled` flag for all organization writes and delegated reads | Administrators | Admin SDK only |
| `organizationSettings/lodge` | Trustee structure (`unknown`, `three-trustees`, `one-trustee`), its verification stamp and evidence, and a counter of current Trustee-dependent assignments | Administrators | Administrators |
| `organizationGroups/{groupId}` | Classification, recognition, operating status, recruitment configuration, local summary (500 characters, plain text, no contact details), verification stamp, review date, one evidence id, publication stamp | Administrators; `read-group-config` | Administrators; `manage-group-config` (summary, recruitment, review date and evidence only, and only by lowering the review state) |
| `organizationPositions/{positionId}` | Seat identity separate from the holder: scope, role key, capacity, seat limit (`maxHolders`), Trustee model, selection method, term rule, status, and counters of current holders and open vacancies | Administrators; `read-group-config` or `read-assignments` | Administrators |
| `organizationAssignments/{assignmentId}` | Position, opaque persistent `personRef`, holder name, `accountUid` (null until B6), selection method, decision and effective dates, expected end, status, end reason, verification stamp, one evidence id, publication stamp, `supersedesId` | Administrators; `read-assignments` for proposed and current terms only | Administrators; `propose-assignments` may propose, edit and void proposals only |
| `organizationSeats/{seatId}` | Transaction lock: `currentAssignmentId` and `openVacancyId` for one seat | Administrators | Administrators, only together with the matching assignment or vacancy change |
| `organizationVacancies/{vacancyId}` | An explicitly recorded vacancy on a single-holder seat, its verification stamp, evidence and review date | Administrators | Administrators |
| `organizationEvidence/{evidenceId}` | A locator for where one record’s facts can be checked: the target record (`targetType`, `targetId`, `groupId`), kind, 200-character locator, observed date, review date. Never minutes, scans or document contents. Append-only; corrections supersede within the same target | Administrators; `read-evidence` for group evidence only | Administrators; `record-evidence` (group and assignment targets in the grant’s group) |
| `organizationGrants/{uid}__{groupId}` | Capabilities for one account and one group, expiry (365 days by default, at most 400), status | Administrators; the grant holder (own grants only) | Administrators |
| `organizationAudits/{auditId}` | Append-only: action, target, group, actor uid, server time, versions, statuses, changed field names, reason code. No names, contacts, narrative or values | Administrators | Created only in the same write as the change it describes |

Position ids are deterministic: `office--{roleKey}` for Board and appointed offices, `{groupId}--{chair|member|coordinator}` for group roles. Single seats use the position id as the seat id; multi-member seats use `{positionId}__{personRef}`, which blocks the same person from holding two current records in one role. Local group ids start with `local-`, so a proposal can never take a standing committee id.

Code: `src/lib/organization/operations/types.ts` (contracts and ids), `lifecycle.ts` (validation, material fields and review stamps mirrored by the rules), `permissions.ts` (capability evaluation), and `src/lib/firebase/organization.ts` (transactional adapter). Every adapter write re-reads the record in a transaction, rejects a stale `version`, and writes the record and its audit together. Activation, release and vacancy changes also move the seat lock, the position counters and, for Trustee-dependent seats, the lodge counter in the same transaction.

### Evidence model

A record references at most one evidence record through `evidenceId`. The original design allowed a list of up to five ids, but Firestore rules cannot iterate a list and are limited to 10 document reads per request (20 in a batch or transaction), so a list could not be checked reliably. One reference can be checked completely.

- An evidence record names its target: `settings/lodge`, a group, an assignment or a vacancy, plus the target’s group. Creating it checks that the target, if it exists yet, belongs to that group; group evidence must name its own group, and settings evidence has no group.
- Whenever a record sets or changes `evidenceId` or `verifiedDate`, the rules read the evidence and require that it exists, targets this exact record, belongs to the same group, and was observed on or before the verified date. A missing, unrelated, cross-group or later-dated record is refused, verified or not.
- Evidence is immutable, so an unchanged reference does not need rechecking. A correction is a new evidence record that supersedes the old one for the same target.
- Coordinators with `record-evidence` may record evidence only for their group and its assignments. Settings and vacancy evidence is administrator-only.
- Coordinators with `read-evidence` read group evidence only. Assignment evidence follows the historical-assignment boundary, but a rule can apply that boundary only by reading each assignment’s status, which a collection query cannot prove. Until a delegated model exists, all assignment evidence is administrator-only, as are settings and vacancy evidence. A coordinator can still record evidence for a proposal in their group but cannot read it back.

### Verification and publication stamps

`verifiedVersion` (settings, groups, assignments, vacancies) and `approvedVersion` (groups and assignments) hold the record version the review applied to. Verified means a stamp, a verified date and an evidence id; approved needs verified.

- Only an administrator writes a fresh stamp, equal to the record’s new version.
- A stamp carries forward unchanged only when none of the record’s material fields change.
- Without a fresh stamp, a material change lowers the record: verification becomes `needs-review` with no date or stamp, and an approval becomes `withdrawn`. The adapter does this automatically (`applyReviewStamps`); the rules refuse any write that carries a stamp across a material change.
- A coordinator edit can only keep or lower `verificationStatus` and `publication`; it can never raise them.
- A current assignment must stay verified, so a material edit to it requires a fresh administrator verification. Ending a term withdraws its approval; an administrator may re-verify the ended term against evidence for the ending and approve it again.

| Record | Material for verification | Material for publication |
| --- | --- | --- |
| Lodge settings | `trusteeModel`, `evidenceId`, `verifiedDate` | – |
| Group | `name`, `localSummary`, `recognition`, `operatingStatus`, `evidenceId`, `verifiedDate` | `name`, `localSummary`, `recognition`, `operatingStatus`, `recruitment`, `evidenceId` |
| Assignment | `holderName`, `selectionMethod`, `decisionDate`, `effectiveFrom`, `effectiveTo`, `expectedEndDate`, `endReason`, `evidenceId`, `verifiedDate` | The same without `verifiedDate` |
| Vacancy | `observedDate`, `closedReason`, `evidenceId`, `verifiedDate` | – |

Recruitment is operational, so changing it keeps a group’s verification but withdraws its publication approval, because recruitment would appear in published content. Review dates are not material.

### Permission matrix

A capability applies only through an active, unexpired grant for that one group, and only while operations are enabled. One capability never implies another. Each write capability requires its read capability on the same grant. Site roles are unchanged: event publishers and volunteer organizers inherit nothing here.

| Action | Anonymous, member, organizer, publisher | `read-group-config` | `manage-group-config` | `read-assignments` | `propose-assignments` | `read-evidence` | `record-evidence` | Administrator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Read group configuration | – | Own group | (needs read) | – | – | – | – | All |
| Edit summary, recruitment, review date, evidence reference | – | – | Own group, lowering review state only | – | – | – | – | Yes |
| Read positions | – | Own group | – | Own group | – | – | – | All |
| Read proposed and current assignments | – | – | – | Own group | (needs read) | – | – | All |
| Read ended and voided assignments, position history | – | – | – | – | – | – | – | All |
| Propose, edit or void a proposal | – | – | – | – | Own group | – | – | Yes |
| Read group evidence | – | – | – | – | – | Own group | (needs read) | All |
| Read assignment, vacancy and settings evidence | – | – | – | – | – | – | – | All |
| Record evidence for the group or its assignments | – | – | – | – | – | – | Own group | Yes, any target |
| Read audit history | – | – | – | – | – | – | – | Yes |
| Read vacancies, seats, lodge settings, person history | – | – | – | – | – | – | – | Yes |
| Change recognition, operating status, verification, publication | – | – | – | – | – | – | – | Yes |
| Create, edit or retire positions | – | – | – | – | – | – | – | Yes |
| Verify, activate, end or void a current assignment | – | – | – | – | – | – | – | Yes |
| Record, open or close vacancies | – | – | – | – | – | – | – | Yes |
| Set the Trustee structure | – | – | – | – | – | – | – | Yes |
| Grant, renew, change or revoke access | – | – | – | – | – | – | – | Yes, to other non-administrator accounts only |

Milestone 1B adds a seventh capability, `review-interest` (website coordinator). It allows exactly one thing: reading the group’s submitted expressions of interest that members chose to share with coordinators. It has no prerequisite, implies nothing in the table above, and no other capability or site role implies it. See [Milestone 1B](#milestone-1b-committee-coordinator-work-queue). Milestone 3B adds an eighth, `find-volunteers`, on the same terms; see [Milestone 3B](#milestone-3b-find-volunteers-access). Milestone 4B adds a ninth, `record-attendance`; see [Milestone 4B](#milestone-4b-attendance-access).

Audit history stays administrator-only: delegated work does not need it, and it reveals activity across every capability. Ended and voided assignments stay administrator-only for the same reason: a coordinator needs the people in the group now and the proposals in progress, not who served before or which records were withdrawn. The rules check `status` on every document read, so a delegated query must filter on both `groupId` and a `status` of `proposed` or `current` (`listGroupAssignments` does); a query that could return history is refused. Grants cannot be self-issued, edited by their holder, or issued to an administrator. They default to 365 days, cannot exceed 400, and lapse at `expiresAt` without any job running. Reactivating a revoked grant is an explicit renewal that must set a new expiry. A coordinator can never verify, so a proposal always needs an administrator’s review.

### Lifecycle transitions

| Record | Transitions | Guards |
| --- | --- | --- |
| Group recognition | `not-sought → proposed → under-review → recognized / declined / deferred`; `deferred → under-review / not-sought`; `declined → proposed / not-sought`; `recognized → ended` | Standing committees stay `established-by-general-laws`. `recognized` needs verified evidence. A local or special committee is `active` only when recognized; an ended one is inactive or archived. A member-led initiative may be active with any recognition, including `not-sought` or `declined`. Classification never changes. |
| Group operation | `active`, `paused`, `inactive`, `archived` (terminal) | Standing committees stay `active`. Recruitment opens only for an active group with at least one mode. Loss Prevention never recruits a general chair. |
| Position | `active → retired` (terminal) | Structure and selection method never change. Retirement needs `currentHolders == 0` and `openVacancies == 0`. |
| Assignment | `proposed → current / voided`; `current → ended / voided`; `ended` changes review and publication only; `voided` terminal | Proposals are created unverified and private. `current` needs a current verification stamp, the seat lock, a holder slot within `maxHolders`, no open vacancy, an active position and the Trustee check. `ended` needs an end date and a documented reason. Holder, dates and selection are fixed once current. A voided record is private and no longer verified. |
| Vacancy | `recorded → open / withdrawn`; `open → closed / withdrawn`; terminal after | Single-holder seats only. A vacancy is created `recorded`; `open` needs a fresh administrator verification against evidence for that vacancy, a review date, an active position and an empty seat. Never publishable. |
| Trustee structure | `unknown ↔ three-trustees ↔ one-trustee` | A known structure needs verification against settings evidence. It can change only when no current Trustee-dependent assignment exists. |
| Grant | `active ↔ revoked` | Renewal sets a new expiry within 400 days. Revocation is immediate. |

**Position retirement.** Every activation, release, vacancy opening and vacancy closing updates the position’s `currentHolders` or `openVacancies` in the same transaction, and the rules accept a counter change only alongside the matching transition. Retirement reads those counters, so it fails while a single seat is held, while any member of a multi-member role is current, or while a verified vacancy is open. Because every one of these writes touches the position document, concurrent activation and retirement are serialized: one succeeds and the other is rejected.

**Trustee-dependent seats** are the Trustee offices (`trustee-1` to `trustee-3` under three Trustees, `trustee` under one) and every Loss Prevention position (General Laws §33.1, pp. 51–52; §40.3, p. 70). While the structure is unknown or unverified, none of them can become current. A seat for the other structure cannot become current either.

### Structural qualifications

The rules enforce qualifications that follow from the record itself, without judgment:

- Office selection methods follow the sections cited in `roles.yaml` (for example, the Administrator is nominated and elected under §36.1, and appointed officers are appointed by the President under §35.4).
- Standing committee chairs are appointed by the President (§35.5, p. 59), except Loss Prevention, which a Trustee chairs by virtue of office (§40.3, p. 70).
- The Financial Review chair and member are President’s appointees, and the member position holds one person, the second appointee (§35.7, p. 60). The Chaplain serves by virtue of that office and is not recorded as a Financial Review member assignment.
- The Application Review chair and members are appointed by the President (§28.3, p. 47). Neither `other-documented` nor `by-virtue-of-office` is accepted for those positions or their assignments. The President’s own membership of committees other than Financial Review (§35.5, p. 59) follows from the office and is not recorded as an Application Review member assignment.
- The Loss Prevention member position holds at most two people under either Trustee structure (§40.3, p. 70). Under one Trustee they are appointed by the President, so activation refuses any other method. Under three Trustees the section does not say how they are chosen, so `other-documented` is also allowed. Because the Trustee structure cannot change while a Loss Prevention member is current, a current member’s method always matches the structure.
- Member-led initiatives use `member-led` or `other-documented`; local and special committees use a lodge decision (`appointed-by-president` or `other-documented`), never `member-led`.
- An assignment uses its position’s selection method. `other-documented` may replace it only where the General Laws prescribe no method: positions in local committees, special committees and member-led initiatives, and standing committee roles other than chairs and the Financial Review and Application Review members. It never overrides an office, a standing committee chair, the Loss Prevention chair, or the Financial Review and Application Review appointments. No other exception is modeled; one would need its own reviewed design.

These need human verification by the administrator who verifies the assignment, and are listed in the review checklist rather than enforced:

- No elected officer other than the Chaplain serves on Financial Review, and the Chaplain does not chair it (§35.7, p. 60). Checking this needs the holder’s other offices, which depends on consistent `personRef` reuse.
- Every Moose Legion Committee member is an active Legionnaire (§35.5, p. 59). The website cannot know Legion status.
- Anything else that depends on facts outside these records, such as eligibility, good standing or local bylaws.

### Release controls

There are two independent controls. Only one of them is security.

| Control | What it is | What it does | What it does not do |
| --- | --- | --- | --- |
| `PUBLIC_ORGANIZATION_OPERATIONS` | A public build flag (`organizationPersistenceAvailable()`) | Lets a build show organization screens and call the adapter. Preview domains cannot write either way (`assertOperationalMutationsAllowed`). | Anyone can change a browser build or call Firestore directly, so this flag protects nothing. |
| `organizationSettings/control` `enabled` | A Firestore document only the Admin SDK can write | When absent or `false`, rules refuse every organization write, for administrators too, and refuse every delegated read. Administrators keep read access to records and audits. | Does not revoke grants or sign anyone out; it suspends them. |

The rules tests confirm that with the control off, group, position, assignment, evidence, vacancy, lodge settings and grant writes are all refused, delegated reads are refused, and administrator reads still work.

**Emergency access revocation**, in order:

1. Set `organizationSettings/control` to `{ enabled: false }` with the Admin SDK. This immediately stops every organization write and every delegated read; no deploy is needed.
2. If one account is the concern, revoke its grants (`revokeGroupAccess`) once operations are re-enabled, or set its grant documents to `status: 'revoked'` and `revokedAt` to the current time with the Admin SDK while they are off.
3. If an administrator account is the concern, change its `users/{uid}.role` with the Admin SDK and disable the account in Firebase Authentication.
4. Review `organizationAudits` (administrators only) for what changed, then re-enable by setting `enabled: true`.

### Enabling it later

1. Merge only after review. Merging to `main` deploys these additive rules and indexes with the next release (see [DEPLOYMENT.md](DEPLOYMENT.md)). With no control document, every organization write and delegated read is refused, and there is no data to read.
2. Scott creates `organizationSettings/control` with `enabled: true` using the Admin SDK, only after B5 exists and the release-gate decisions below are made.
3. A build sets `PUBLIC_ORGANIZATION_OPERATIONS=true`.

### Design decisions

Settled during the corrective review:

- **Person identity.** Assignments keep a persistent opaque `personRef` (`newPersonRef()`), reused for the same person across terms. There is no people collection. `listPersonAssignments` gives administrators a private history query for a future assignment-history picker in B5; delegated grants cannot run it.
- **Terminations and vacancies** stay with administrators. Coordinators propose; they never activate, end or record vacancies.
- **Grants** default to 365 days, never exceed 400, and need explicit renewal.
- **Account linking and member self-view** are reserved for B6. `accountUid` must be null until then.
- **Structural qualifications** are enforced where they are deterministic; the rest are listed above for human verification.

### Remaining limitations

- **Rules evaluation limits.** Activating or ending a Trustee-dependent assignment writes five documents in one transaction and evaluates close to Firestore’s 1000-expression limit. To stay inside it, assignment updates check each field format only when that field changes, and counter updates skip the full shape check. The heaviest case (ending a Trustee-dependent term with fresh verification) has a rules test; any later rule added to that path must keep it passing.
- **Cross-person qualifications** listed above depend on administrators reusing `personRef` consistently. Nothing enforces that two references are not the same person.
- **Retention.** How long voided proposals, revoked grants and superseded evidence are kept, and who approves redaction, is undecided.
- **Release gates from the plan** still apply before any local claim: which bylaws and Trustee structure apply, who can authenticate them, and who owns each review queue.

## Phase B5a: organization administration

Scott authorized B5a as the first reviewable slice of Phase B5: private `/admin/organization/` screens for group configuration and Trustee settings. Positions, assignments, vacancies, grant editing, audits UI, and public projections stay deferred (B5b/B5c/B6).

### What shipped

| Surface | Who | Notes |
| --- | --- | --- |
| `/admin/organization/` | Administrators; grant holders with `read-group-config` | Overview, control/disabled honesty, grant summary |
| `/admin/organization/groups/` | Same | Eleven standing definitions always listed for administrators (even with no overlay); scoped delegates see only permitted groups |
| `/admin/organization/group/?id=` | Same | Standing overlay create/edit; local/special/member-initiative create (admin); evidence; safe recognition/operating transitions; archive confirmation |
| `/admin/organization/settings/` | Administrators only | Trustee model unknown/verified, settings evidence, dependent-seat warning |

Reuse: `AdminLayout`, `adminRoutes`, admin-gate/session, FormController, OperationLock, async actions, notify, B4 adapter/lifecycle/permissions/rules. Grants are a **path-scoped exception** in the admin gate — they never promote a website role or unlock calendar, volunteers, announcements, or users.

### Adapter additions (still private)

- `organizationClientDb()` for reads when Firebase is configured; `organizationDb()` for mutations (still requires `PUBLIC_ORGANIZATION_OPERATIONS` and refuses preview hosts).
- `getOrganizationControl`, `getLodgeSettings`, `getOrganizationGroup`, `listOrganizationGroups` (bounded, cursor pagination), `getOrganizationGroupsByIds`.
- `recordEvidence(..., evidenceId?)` accepts a reserved id so partial-save retries do not invent a second locator.
- Indexes for group list filters and own-grants queries.

### Save and permission-revalidation invariants

Group detail and Trustee settings keep three tokens separate: the authorization identity (UID, access fingerprint, control, and access epoch), the permission-lookup generation that drops out-of-order checks, and the save/draft/attempt owner (`OperationLock` plus opaque pending id). A routine same-access poll or focus recheck increments only the lookup generation. After equivalent access is confirmed, the original save continues and reconciles the exact attempt from authoritative server reads of the target and evidence. A pending authorization check is not authorization to display private results, start additional writes, or restore data. Actual sign-out, account switch, grant/control loss, or unverified access fails closed immediately, clears private DOM, and purges recovery storage. A stored retry keeps its original predecessor, including an explicit null, so a reload of an already-linked id cannot self-supersede.

### B5a save lifecycle

The group and Trustee forms share one lifecycle. The pure model is `src/lib/organization/operations/save-lifecycle.ts`. The DOM-free orchestrator is `src/lib/firebase/organization-save.ts`. The form ownership and save states are `src/scripts/admin-organization-form-lifecycle.ts`, and the evidence draft and recovery panel is also shared there.

**Eight identities, kept apart.**

1. *Authorization identity:* UID, access fingerprint, control, and access epoch (`admin-organization-shared`).
2. *Lookup generation:* only the newest permission lookup may settle. It never abandons work by itself.
3. *Target identity and revision:* `TrackedTarget` (`group` or `settings`, with its id) and `TargetRevision` (`version`, `lastAuditId`, `evidenceId`).
4. *Save attempt:* a caller-reserved `oa_…` audit id. The B4 transaction writes it to `lastAuditId` and to its audit record. `WriteAttempt` keeps every id sent from the same base revision.
5. *Operation ownership:* one `OperationTicket` at a time (`load`, `save`, `restore`, `reconcile`, `supersede`). Live draft ownership is separate (below).
6. *Evidence persistence:* a reserved `ev_…` id, appended idempotently. A retry with a different payload under the same id is rejected.
7. *Commit outcome:* `CommitOutcome`, decided only from authoritative reads. A version increase alone is never success.
8. *Reconciliation and recovery:* opaque `PendingEvidenceRef` and `PendingWriteRef` (IDs and versions only) in session storage, under `1907.org.pendingEvidence` and `1907.org.pendingWrite`.

**Operation identity.** `src/lib/organization/operations/operation-identity.ts` defines one immutable `SaveOperation` per save, shared by both forms through `FormLifecycle.resolveSaveOperation`. Its key is computed from the normalized persistence intent (`SaveIntent`) *after* reserved ids are resolved. The key covers the account, the target, the base version and base audit id, the target write payload (including the resolved evidence id), the reason code, the verification and publication intent, and the evidence append: its reserved id and its immutable payload, including the original predecessor. An identical intent reuses the audit id. Any difference reserves a new one. The visible-field `snapshot()` is only the dirty-state check; it is never an identity. The same visible text under a new evidence id or predecessor is a different operation. The access fingerprint is not part of the key, so a routine same-access refresh keeps the operation; access loss (`invalidate`), a private-state clear, and every load forget it. Each form has one draft composer (`composeGroupDraft`, `composeSettingsDraft`) used by both the save path and background matching, so the two cannot disagree. Background matching never reserves an id, so a locator without a reserved id matches no earlier operation. Keys contain draft text and stay in memory; only opaque ids and versions are persisted. The current operation's audit id is mirrored as `data-org-attempt` for tests.

**Live draft ownership.** Persistence identity says *which operation* is being committed; it cannot say whether the form still belongs to it, because incomplete evidence, an unsaved reservation, or an edit that restores the same text are not part of any persistence intent. `FormLifecycle` therefore keeps a separate draft claim: an edit generation plus a fingerprint of everything the member can see or has entered (`draftFingerprint`: the visible snapshot, the reserved evidence id and the hidden evidence id). Every member action (`input` and `change` events, Clear, supersede) calls `noteDraftEdit`, which retires the claim. The system claims the draft only when it put it there: `claimDraft(auditId)` when a save starts from it, and `claimDraft()` when a load or restore finishes. `ownsDraft(auditId?)` is true only while the generation and fingerprint are unchanged and, when given, the claim belongs to that operation. Access loss and private clears release the claim.

**Exact-owner settlement.** `settleBackgroundOutcome` answers three questions separately: persistence identity (is the committed audit id the current operation, and does the draft still describe exactly it), live draft ownership (`draftOwned`), and the authoritative outcome. Only all three together replace the form (`current-committed`). This operation's commit under a changed or unowned draft is reported as `committed-draft-changed`: its journal and its own evidence reference go, the form becomes stale and the newer draft (including partial evidence and pending reservations) is kept untouched. A commit by any other journalled id is reported as an earlier commit (a conflict, never success). A background evidence restore (`reconcile` ticket) returns `deferred` without touching anything when the draft is not owned; explicit retries and loads may still restore. The save path applies the same rule before reloading. `clearPendingWriteRef` removes the journal only while its latest audit id is still the one being settled, and `clearGroupPendingRef` and `clearSettingsPendingRef` remove an evidence reference only while it still names the expected reserved id.

**Outcome proof and journals.** An `unknown` outcome carries its proof class: `target-unavailable` (the target could not be read), `audit-unavailable` (the target moved past base+1 and the audit read failed transiently), `audit-restricted` (the account cannot read audits, or the read was denied; delegate permissions are not expanded), or `revision-ambiguous` (our audit id at an unexpected revision). `journalRetainable` keeps the write journal only for the two retryable classes, whatever the role; a load, a reload, background reconciliation (now also from `idle` and `conflict` while a journal exists) and a later audit read settle it. A journal that no in-memory operation owns (after a reload, or from an earlier base) is settled for its status note only and never confirms the current draft. Before a save journals a new base, any journal from another base is reconciled first; while its proof is still retryable the save is refused, so a newer save never silently overwrites an unresolved earlier one.

**Unresolved journal integrity.** An unresolved transaction stays recoverable until an authoritative read establishes its outcome or a permitted disposition (sign-out, account change, access loss, or a non-retryable proof class) removes it. Three things are kept apart: validation of the current invocation, the reconciled outcome of the current operation, and the unresolved outcomes of earlier journalled attempts. A validation error from the target write (for example the adapter's "That group already exists." on a retried create) proves only that this invocation wrote nothing; an earlier send of the same or another journalled attempt may have committed. `executeTrackedSave` therefore reports `rejected` (which clears the journal) only when reconciliation proved no journalled attempt committed (`not-committed`, `conflict`). When the proof is unavailable it reports `rejected-unresolved`: the form shows the validation message and that the earlier outcome is still being confirmed, moves to `outcome-unknown`, and keeps the journal, the create pointer and the evidence reference. The same applies to local and standing-overlay creation and to Trustee settings initialization and updates. The journal is bounded but never truncated: `mergeAttemptAuditIds` keeps every id, and a distinct attempt that would take a journal past `MAX_JOURNAL_ATTEMPTS` (8) is admitted only after the earlier attempts are reconciled, before any evidence or target write. A proven non-commit restarts the journal with the new attempt; a proven earlier commit or a conflict is reported instead of writing; unavailable proof refuses the attempt (`journal-full`) and leaves everything unchanged. Identical retries of a journalled attempt never grow the journal and are always admitted. A save clears only the journal it wrote, or the stored journal its admission settled.

**Detached journal draft ownership.** A save claims the draft for its operation before admission, so a refused attempt leaves a valid claim for an operation that was never journalled. A valid claim therefore does not mean the draft belongs to the operation being reconciled. When a detached journal (one the current operation is not in) proves an earlier create, `draftReplaceableBy(auditId)` allows the automatic reload only for an untouched system-loaded draft (`claimDraft()`) or a draft owned by exactly the committed operation. A refused newer attempt and newer edits are kept with their pending evidence reservation: the earlier commit is reported, the form moves to `conflict`, the URL moves to the created group, and only an explicit Reload replaces the draft. In both forms, `detachedLeftDraftStale` moves the form to `conflict` when a detached settlement shows the record moved past the base the form still displays (an earlier commit, another editor or a superseded revision), so a stale draft never stays writable. A null base is a real revision (the target did not exist yet), so this covers standing-overlay creation and Trustee settings initialization as well as numeric revisions; `?new=1` local creation keeps its own adoption rules. A proven non-commit or a retryable read failure leaves the draft current, and a form already loaded at a later revision is not stale.

**Exact evidence restore.** `EvidenceDraftPanel.fill` restores every authoritative field exactly, including a null review date (the shared review-by field is cleared), and a restore rewrites the stored reference with the server's predecessor. An identical retry therefore sends the same immutable payload under the original evidence id and predecessor; a changed payload is refused, never replaced by new evidence.

**Local group creation recovery.** A `?new=1` create writes an account-scoped opaque pointer (`1907.org.pendingWrite.create.v1.<uid>`, the group id only) with its journal, with or without evidence. On reload, `?new=1` reconciles the pointer's journal before showing an empty draft. Only a commit proven by this account's reserved audit id (`committed`, `committed-then-changed`) adopts the group: the pointer and the create evidence key are released and the page moves to `?id=` and loads the authoritative edit form. Background reconciliation and the save path adopt the same way, and reload the form only while the draft is still owned; otherwise the URL points at the created group and the newer edits are kept. Another editor's create is a conflict and is never adopted; a group that merely exists proves nothing. Retryable proof keeps the pointer and journal; a proven non-commit or a conflict releases them. A save that would create a different group first settles the pointer's unresolved journal. Sign-out, account change and access loss purge the pointer with every other reference.

**States and legal transitions.** `idle`, `loading`, `saving`, `conflict`, `outcome-unknown`, `recovery-unverified`, `access-lost`. Illegal transitions change nothing. `access-lost` wins from every state and only a load leaves it. Saving is allowed only from `idle` or `outcome-unknown`. A conflict blocks saving until a reload. Recovery that cannot be verified blocks saving until it is checked.

**Invariants.**

- Only the current ticket mutates drafts, refs, status, or save state. Ownership is checked synchronously before each effect and after each await (`owns`, then `stillOwns` after the settle wait).
- A save is exclusive. Nothing but access loss preempts it. Background reconciliation starts only when the form is idle and the save lock is free. Member edits preempt background work.
- A routine same-access refresh does not abandon a save. A failed settle does.
- A reference is removed only for an authoritative reason: the target links it, it names another record, the user clears it, the form is not readable, the attempt is confirmed or provably never committed, or access is lost (purge).
- A transient read failure keeps the reference and hides unverified contents. The original payload and predecessor are kept. A delegated `get` that is denied is treated as absent only after a forced revalidation confirms the same access still includes evidence reads.
- Commit proof: a target carrying our reserved audit id at exactly base+1 is success. Another audit at base+1 is a conflict. A later revision needs the audit record, which only an administrator can read. A delegate gets `unknown` (superseded, `audit-restricted`), never success. A transient audit read failure is `audit-unavailable` and keeps the journal.
- A persistence identity match alone never replaces or clears the form; the live draft must also still be owned.
- Retries of an identical operation reuse the audit id. The rules refuse to reuse an audit id, so a retry cannot write twice. Two distinct operations never share an audit id.
- An earlier operation's commit never confirms a newer one, and reconciliation clears only the exact operation's journal and evidence reference.

**Test coverage.** Unit tests in `tests/organization-save-lifecycle.test.ts` cover classification, transitions, read-failure classes, result presentation, operation identity (every intent part separates operations, identical intents reuse, earlier commits never confirm a newer operation), proof classes and journal retention, non-evicting journal merges and the presentation of refused invocations with unresolved earlier attempts, live draft ownership including detached-journal replacement and staleness, and ticket ownership (49). The emulator suite `tests/rules/organization-save-lifecycle.test.ts` runs the real orchestrator and adapter against the real rules for both targets: normal save, failure before and after commit, another editor, audit proof, repeated retries, interrupted evidence append, transient read failure, superseding predecessor, ownership loss, delegated revocation, controls disabled, the superseding-after-unknown-commit reproductions, audit proof unavailable then proven by a later read, exact recovery of every immutable evidence field with null and dated review dates, and local creation with and without evidence before and after the create, including another editor's create. "Unresolved journal integrity" drives the production merge, orchestrator and presentation against one journal: a committed create with a lost response and repeated failed reads, identical and modified retries refused by the real duplicate-create validation, with and without evidence, for local and standing-overlay creation; Trustee settings initialization; more than eight distinct attempts from an unresolved base for group and settings updates, a delegated coordinator and local creation, with safe refusal at capacity, recognition of the earliest commit and admission that restarts a provably uncommitted journal; and a revoked delegate at capacity (56). The browser matrix in `tests/browser/organization-admin.spec.ts` ("B5a save lifecycle matrix") runs both forms through the same scenarios with fault injection and checks `data-org-save-state`, `data-org-attempt`, lock state, status, storage, evidence and audit counts. It includes background reconciliation of A while superseding B is drafted, saving B before reconciliation, a changed payload after an unknown commit, a routine refresh during an unknown outcome, partial evidence after an ambiguous target-only save, edits before and during background reconciliation, a reserved but incomplete superseding attempt, an untouched draft still being confirmed, audit proof unavailable after another editor (background and reload, including a blocked newer save), and null and dated review-date restore, and more than eight distinct attempts after an ambiguous commit with an identical retry at capacity, a refused ninth attempt that writes no evidence, and recognition of the earliest commit once reads recover, and background-only settlement after a refused ninth attempt that keeps its draft and evidence reservation, marks it stale and reloads only on request (50). "B5a local group creation recovery" covers reload and background adoption with and without evidence, interruption before the create, kept edits after an ambiguous create, another editor's create, sign-out with another account, revocation, and a real duplicate-create refusal during failed reconciliation (identical and modified retries, reload while unresolved, background adoption, account switching and revocation), and background-only confirmation of create A after a ninth attempt refused at capacity, with and without pending evidence, which keeps the refused draft, adopts A's URL and never reloads automatically (17). "B5a detached settlement of absent-record creates" runs the same refused-ninth-attempt background settlement for standing-overlay creation and Trustee settings initialization: the draft and evidence reservation are kept, the form is stale, Save writes no evidence or audit, and only an explicit Reload loads revision 1 (2). Earlier browser races are preserved.

### Release controls (unchanged)

`PUBLIC_ORGANIZATION_OPERATIONS` stays default-off. `organizationSettings/control.enabled` stays absent/false fail-closed. Preview may show disabled controls; it must not enable production or fake working mutations. Emulator fixtures only for mutation demos.

### Acceptance limitations

Hosting preview cannot mutate organization records (`assertOperationalMutationsAllowed`). Administrator reads work when control is off; delegated reads/writes need control enabled. Screenshots and browser coverage use the Auth/Firestore emulators with synthetic Technology (`local-technology`) and Community Volunteer (`local-community-volunteer`) examples — no real people, partners, or local claims.

### Deferred (not B5a)

- **B5b** — positions, assignments, vacancies, history screens
- **B5c** — grant editor and audit browser
- **B6a/B6b** — public projections and verified account linking
- **C7/C8, D9–D11, V1–V4** — associations, interest, service planning, notifications, forwarding (C8 has since shipped as milestone 1A, below)

## Milestone 1A: committee sign-ups

Members browse committees, say they would like to help, and manage those requests in My 1907. It reuses the B5a group records and their recruitment configuration. Standing committee definitions stay in git; there is no second committee database. Coordinator review, delegation, acceptance and appointments belong to 1B and B5b.

### Data model

| Collection | Holds | Read | Write |
| --- | --- | --- | --- |
| `organizationPublicGroups/{groupId}` | The only public view of a group: `groupId`, `classification`, `name`, `localSummary`, `recognition`, `operatingStatus`, `recruitment` (without the `chair` mode), `approvedVersion`, `visibleUntil` (the group’s review date), `updatedAt`. No evidence, audit, verification, assignment, grant or account fields. | Everyone, through `visibleUntil` (server time); afterwards administrators and the group’s `manage-group-config` holders only | Administrators and `manage-group-config` holders, only as an exact copy of the approved group (see below) |
| `organizationInterests/{uid}__{groupId}` | `uid`, `groupId`, `mode` (`serve` or `help-occasionally`), `status` (`submitted` or `withdrawn`), `version`, `createdAt`, `updatedAt`, `submittedAt`, `withdrawnAt`; since 1B also `coordinatorSharing`, `contactName`, `contactEmail` | The owning account; administrators; since 1B, the group’s website coordinators for shared, submitted requests | The owning account only. Never deleted. |

Pure rules live in `src/lib/organization/operations/interest.ts` (`publicGroupFor`, `interestAvailability`, `lodgeDateBounds`, labels and notices). The adapters are `updateGroup` and `listPublicGroups`/`getPublicGroup` in `src/lib/firebase/organization.ts`, and `submitInterest`, `withdrawInterest`, `getMyInterest`, `listMyInterests` and `listGroupInterests` in `src/lib/firebase/organization-interest.ts`. Two composite indexes cover `uid` + `updatedAt` and `groupId` + `submittedAt`; the public directory query uses the automatic single-field index on `visibleUntil`.

### When a group is shown

A group has a public display only while it is approved, verified, has a review date, is active or paused, and (for local and special committees) is recognized. Member-led initiatives are always labeled as not official lodge committees unless recognized. `updateGroup` reads the display in the same transaction and replaces or deletes it whenever the approval or review date changes; nothing else writes it.

- The display’s rule requires every field to equal the approved group record after the write, so it cannot carry anything an administrator did not approve.
- A group save is refused if it would leave a display whose `approvedVersion` or `visibleUntil` no longer matches. Withdrawing approval nulls `approvedVersion` and any material change replaces it, so a stale summary, name or recruitment setting cannot stay public. The check runs in the rule for the audit that every group save must create in the same write, because the group rule itself is at Firestore’s 1,000-expression limit for coordinator saves. It checks only this direction; the adapter creates the display when a group becomes publishable.
- A display may be deleted only when its group may no longer be shown.
- Expiry is enforced by the rules, not the browser. A display is publicly readable only while `visibleUntil` is on or after the lodge date read from server time at UTC−4 (the same bound the interest rules use). After that, a direct read is refused for everyone except administrators and the group’s `manage-group-config` holders, who still need it to replace or remove the display in the same transaction as the group save and its audit.
- Directory queries must filter `visibleUntil >= <lodge date>` so the rules can prove every result is current; an unfiltered or earlier-dated query is refused. If the device clock trails the server, `listPublicGroups` retries once with the next date. Any other refusal fails closed and the page keeps its educational content.
- Public reads use `getDocFromServer`/`getDocsFromServer`, never the cache, and the adapters also drop anything past `visibleUntil`. A missing, expired or refused display reads as “not listed”, so expired or withdrawn local names, summaries and recruitment do not appear on directory cards, profile pages, `/group/?id=…`, the interest flow or My committees.
- No scheduled cleanup is involved; an expired display stays private until an administrator or coordinator saves the group again.
- A coordinator who changes recruitment withdraws approval (B4), so the display disappears until an administrator approves the change.

### Submitting and withdrawing

- Rules accept a new or renewed request only when organization operations are enabled, the display exists and is current, the group is active, recruitment is `open`, the mode is offered, and the dates allow it. `chair` is never accepted and never shown.
- Lodge dates are America/New_York. Rules compare against today read at UTC−5 for opening dates and UTC−4 for closing and review dates, so a window never opens early or closes late; near midnight it can refuse for up to an hour. The client uses the same bounds.
- The id is the account plus the group, and each write is a transaction that reads first. A repeat, retry or concurrent submission finds the existing request (`already-submitted`) instead of adding one.
- Withdrawal needs only enabled operations and ownership, so it works after recruitment closes. Resubmission must pass the recruitment checks again and may change the mode.
- Nobody can change a request’s owner or group, write another account’s request, or delete one. Administrators can read but not write requests.

### Who sees what

- Anonymous visitors and other members cannot read or list any request. Organization grants, including every capability on the same group, give no access.
- The member sees their own requests in **My committees** on `/account/`. The list clears on sign-out or account change.
- Administrators review one group at a time at `/admin/organization/interest/`. In 1A this path was administrator-only; 1B opens it to website coordinators for their own groups (see below), and other grant holders are still refused. Administrator rows show the account’s name and email from `users/{uid}`, the preference, status and dates. Requests load 100 at a time, newest first; the status says when more are available and **Load more requests** reads the next page.

### Session and access lifecycle

- **Sign-up flow and My committees.** Both track the *ready* account (signed in with a loaded profile). Any change to it — sign-in, sign-out, switching accounts, a failed or reloading profile — starts a new epoch that clears private state immediately. Responses, confirmations and notifications from an earlier epoch are dropped. Loading the new account never waits on the operation lock. Both pages give each epoch its own lock and action handles, so an earlier account’s submission or withdrawal cannot hold up the new account, and its `finally` cleanup (`createAsyncAction` with `owns`) cannot re-enable or relabel the new account’s buttons. Ownership is checked again after every wait, including a failed recruitment recheck after a refused submission. While a submission is in progress, Back is disabled and the selection cannot change. Locks are released in `finally` on success and failure. A recovered profile reloads the account’s request.
- **Recruitment closing during submission.** A refused submission re-reads the display from the server; if recruitment is no longer open, the flow shows why instead of leaving the review screen up. Retries go through the same `{uid}__{groupId}` transaction, so they still produce one record.
- **Interest review.** A pending access check hides the review and cancels any read in flight. If the check settles with unchanged administrator access, the interrupted read (or group list) starts again from its first page. A different signed-in account, lost administrator access or any other access change purges every row first. Responses are dropped unless they match the current access check and the selected group, and each read ends in a final status.
- Emulator builds expose `window.__1907InterestDelay` so browser tests can hold a response at a named point; `scripts/assert-firebase-build.mjs` fails a production build that contains it.
- Before submitting, the member sees exactly what administrators can see, and that interest is not an appointment, does not establish Moose membership or eligibility, is not a volunteer commitment and gives no website permissions. The flow collects nothing the account already holds.

### Pages

| URL | Behavior |
| --- | --- |
| `/get-involved/committees/<id>/` | An **I’m Interested** box under “How you can help” and the approved local summary under “At Lacey Moose Lodge #1907”. Without a display it keeps the educational text. |
| `/get-involved/committees/` | “Accepting interest” badges and a list of listed local committees and member-led initiatives. |
| `/get-involved/committees/group/?id=local-…` | One listed local group. Unlisted ids show “Group not listed”. |
| `/get-involved/committees/interest/?group=…` | Sign in, choose how to help, review, submit, confirmation. |

All public reads go to `organizationPublicGroups` only, and only when the build sets `PUBLIC_ORGANIZATION_OPERATIONS=true`. Writes use `organizationDb()`, so they are refused on Hosting previews and when the build flag is off; rules also require `organizationSettings/control.enabled`. The service worker already skips `/account/`, `/admin/` and cross-origin Firestore traffic.

### Tests

`tests/rules/organization-interest.test.ts` runs the real adapters and direct writes against the emulator rules, including expired displays (direct reads, mixed directory queries, a trailing device clock, withdrawn publication, maintenance by administrators and coordinators, withdrawal afterwards) and paged administrator reads. `tests/browser/committee-interest.spec.ts` covers anonymous browsing, the full member flow, administrator review, refusals, the disabled control, another member’s view and a phone-sized screen, plus expired and withdrawn displays on every public page, recruitment closing mid-submission, account switching and sign-out during submission, withdrawal and loading, a second account submitting or withdrawing while the first account’s response is still held (and releasing it changing nothing), a failed recruitment recheck after sign-out or an account switch, Back blocked during submission, a same-account profile failure and recovery, concurrent submissions from two tabs, and administrator permission refresh, group changes, paging and revocation during outstanding reads. It uses the fictional Kitchen and Garden Committees (`local-kitchen`, `local-garden`) and emulator-only displays. `tests/organization-interest.test.ts` covers the pure rules.

### Not in 1A

Coordinator review and delegation (1B), appointments and vacancies (B5b), public rosters, the skills registry, volunteer matching, recurring shifts, hours, workspaces, notifications, election features, and links from groups to events, opportunities and announcements (C7, delivered separately; see [Committee related activity (C7)](#committee-related-activity-c7)).

## Milestone 1B: committee coordinator work queue

An administrator designates a registered website account as a **website coordinator** for one group. Members who express interest can choose to share their name and email with that group’s coordinators, who then follow up from a private queue by email. A website coordinator designation is not a lodge office, a committee chair designation or an appointment, and it does not verify Moose membership. It gives no other website role or permission.

### Capability

- `review-interest` is a grant capability on the existing `organizationGrants/{uid}__{groupId}` record. Like every capability it applies only to that group, only while the grant is `active` and unexpired, and only while `organizationSettings/control.enabled` is true. It has no prerequisite, implies no other capability, and no other capability or site role implies it.
- It allows exactly one read: the group’s expressions of interest that are `submitted` and have `coordinatorSharing == true`. The rule for `get` and `list` is `coordinatorMayReadInterest`, which checks the record’s own `groupId`, `status` and `coordinatorSharing` before `hasOrgCapability(groupId, 'review-interest')`. A query must therefore filter `groupId ==`, `status == 'submitted'` and `coordinatorSharing == true` (`listCoordinatorInterests` does, ordered by `submittedAt` descending, 100 per page); any query that could return another group, an unshared request or a withdrawn one is refused.
- A coordinator cannot read `users/{uid}`, group records, positions, assignments, evidence, audits, vacancies, seats, settings, Trustee settings or anyone else’s grant, and cannot write any request. The only account data a coordinator sees is the contact snapshot the member chose to share.
- Path access (`canAccessOrganizationAdminPath`): a coordinator may open `/admin/organization/` and `/admin/organization/interest/`, and nothing else under `/admin/`. Group pages, the group list and settings still need `read-group-config` or administrator rights. The admin navigation shows **Organization** and **Interest queue** to coordinators.
- The page’s operations probe (`admin-organization-shared.ts`) uses a config read when the account has `read-group-config`. A coordinator without it probes with a one-row coordinator queue query instead, so it never needs, or receives, configuration access. A refusal there means operations are off, and the queue says coordinator access is paused.

### Designating coordinators

The administrator’s group page (`/admin/organization/group/?id=…`) has a **Website coordinators** section (`src/scripts/admin-organization-coordinators.ts`). It is not a general grant editor.

- **Find account** looks up an existing registered account by email (`findManagedUserByEmail`, administrator-only, unique match only, read from the server). Administrators, the administrator’s own account and unknown emails are refused with an explanation. People must sign in to the site once before they can be designated. Only the latest search can fill the candidate, and editing the email removes it; a search interrupted by an access check runs again if access settles unchanged and the email is the same.
- **Grant coordinator access** (`grantCoordinatorReview`) reads the grant in a transaction and plans the change with `planCoordinatorGrant`: create a grant with `review-interest` only; add `review-interest` to an active grant, keeping its other capabilities and expiry; do nothing if it is already there; or renew a revoked or expired grant with `review-interest` only, so that lapsed unrelated capabilities are never silently restored. **Access lasts (days)** applies to new and renewed access: 365 by default, a whole number from 1 to 400 (`parseGrantDays`). Any other value is refused with a message, never replaced by the default.
- The list (`listCoordinatorGrants`) is a server query on `groupId`, `capabilities array-contains 'review-interest'`, ordered by `uid`, 100 per page. Unrelated grants for the group never take a place on a page, nothing is truncated, and **Load more coordinators** reads the next page. Each row shows **Active until**, **Expired on** or **Removed**, and a note when the grant also holds other capabilities. Account names are read from the server.
- **Renew coordinator access** (`renewCoordinatorReview`) appears only for lapsed access and sets `review-interest` alone with a new expiry.
- **Remove coordinator access** (`removeCoordinatorReview`, after confirmation) follows `planCoordinatorRemoval`. A grant that held only `review-interest` is revoked. Otherwise only `review-interest` is removed, keeping the other capabilities, status and expiry. An expired grant that still lists other capabilities is left alone, because its coordinator access has already stopped and the rules do not allow editing an expired grant without renewing it.
- Every change uses the existing grant writers: version check, transaction, paired audit, no self-grants and no administrator targets.
- When a change starts, it fixes the acting administrator’s uid, the access check it started under, the target account, the group, the grant revision and the duration. After each asynchronous step it confirms that the same access check is still settled and the same administrator is signed in. If not, it stops without writing: an access check under way when it starts gives “nothing was changed”, and an earlier administrator’s change can never run, or be audited, as a later one. Audits record the fixed administrator as `byUid`.
- The section follows the page’s access subscription: a pending check hides it and cancels its read and search, unchanged access resumes them, and any other change, or a different signed-in account, clears it and retires earlier operations. A change that finishes during a check is not shown; the list reloads once access settles, at the depth already shown. A reload that has to wait for a change in progress runs when it finishes.

### Disclosure and consent

- The interest form shows, before submission, who can see the request (`interestVisibilityNote`) and an unchecked, optional checkbox: “Share my name and email with this group’s website coordinators so they can contact me”, with `interestSharingNote` explaining what a coordinator is and is not. The review step and the confirmation repeat the choice.
- When the member opts in, the record stores `coordinatorSharing: true` with a minimal snapshot: `contactName` (the account’s display name, or the email; 1–120 characters) and `contactEmail`. The rules require `contactEmail == request.auth.token.email`, so it cannot be forged. Without consent both contact fields are `null`. No phone number or other detail is collected.
- **My committees** shows each submitted request’s sharing status, with **Share with coordinators** or **Stop sharing with coordinators** (`setInterestSharing`). Stopping is allowed even while organization operations are off; starting requires them on. Withdrawal clears the sharing flag and the snapshot in the same write, and resubmission asks again.
- A sharing decision applies only to the revision the member was shown. `setInterestSharing` takes the reviewed `version`, and the interest form passes the version it loaded (0 for no request) when the member opts in. If the request was withdrawn, resubmitted or changed since, for example in another tab, nothing is written: `InterestRevisionConflictError` reloads the request and asks the member to decide again. A decision that already matches the record is `unchanged` at any revision, so repeats stay idempotent.
- Requests saved before 1B have no sharing fields, so the rules treat them as unshared. They never appear to coordinators unless the member later chooses **Share with coordinators**.
- Every write now carries all twelve fields. A page loaded before the 1B rules deploy would write the older nine-field shape, which the new rules refuse; reloading the page fixes it.

### The coordinator queue

- `/admin/organization/interest/` serves both administrators and coordinators (`src/scripts/admin-organization-interest.ts`). Coordinators reach it from **Open the interest queue** in My 1907 (shown only when the account holds active coordinator access) and from the organization overview.
- A coordinator chooses among their own groups only. Names come from the standing committee profiles or the group’s public display, never the private group record. With one group, it opens directly.
- Each row shows the shared name, the shared email as a `mailto` link, the preference and the submission date. **Refresh** reads again from the server; **Load more requests** pages. Empty, loading, no-access and paused states are explicit.
- Administrators keep the full organization-wide review, now with a **Shared with coordinators** column. Links to group and Trustee administration appear only for administrators.
- Lifecycle builds on 1A: sign-out and account switches purge rows immediately; a pending access check hides the queue and cancels reads; changed, expired or revoked access, or operations switched off, clears everything. Changing group or refreshing cancels earlier reads, and late responses are dropped.
- The queue reconciles with the server. Every access check (about every 15 seconds while the page is open) removes the rows shown and remembers the group and how many rows were open. When access settles unchanged, the group is read again from the first page to at least that depth, and only the server’s answer is shown. **Refresh** does the same. A request that was withdrawn or is no longer shared, and its contact link, therefore never reappears, and no manual refresh is needed.
- While a reconciliation is in progress, the selected group stays chosen, the status reads “Checking which requests are current…”, **Load more requests** is hidden and **Refresh** is disabled; their handlers refuse to start another read. If the read fails, nothing unconfirmed is shown, and **Refresh** (or the next unchanged access check) retries at the same depth. Every read cancels the earlier ones, so a late response can never restore removed contact details.

### Index and deployment

`firestore.indexes.json` adds a composite index on `organizationInterests` (`groupId`, `status`, `coordinatorSharing`, `submittedAt` descending) for the coordinator query, and one on `organizationGrants` (`groupId`, `capabilities` array-contains, `uid`) for the coordinator list. The rules and indexes take effect only through the gated production Firestore deploy, which must succeed before Hosting. Hosting previews do not modify production rules or indexes, and production organization operations stay off until Scott enables them.

### Tests

- `tests/rules/organization-coordinators.test.ts` runs the real adapters and direct reads and writes against the rules. It covers creating, adding, repeating, removing, renewing and stale versions; preserving unrelated capabilities and expiry; lapsed and expired grants; and refusals for self-grants, administrators, unknown accounts, non-administrators and disabled operations. It also covers shared and unshared requests, unfiltered queries, other groups, unrelated coordinators, configuration-only holders, organizers, members and visitors; no access to profiles, group records, evidence, audits, grants, settings or assignments; multiple groups; expiry, revocation and operations off; withdrawal, resubmission, legacy records and sharing changes; forged or malformed snapshots; paging; coordinator grants beyond the first page among unrelated grants, with removal on a later page; and sharing decisions tied to the reviewed revision, including stale share and stop-sharing actions and submission consent older than the record.
- `tests/browser/committee-coordinators.spec.ts` runs the acceptance workflow on desktop and phone sizes with fictional Kitchen Committee data. An administrator designates a coordinator, a member opts in, and the coordinator sees the queue from My 1907 but is denied group, settings and user pages. The member stops sharing, shares again and withdraws, and the administrator removes, renews and removes access. The coordinator loses the queue but keeps the account. A lifecycle test covers an access check during a read, group switches, paging past 100, operations switched off, an account switch during an outstanding read and expiry while the queue is open. Regression tests cover withdrawal and stopped sharing while the queue is open (removed at the next access check, with no Refresh), a held response read before withdrawal being dropped, a failed reconciliation clearing rows, reconciliation keeping a second page, consent revoked while a two-page queue is idle (rows hidden through a held reconciliation, forced Load more and Refresh refused, the confirmed 101 rows restored, a failed retry recovered with Refresh, and the revoked email never shown again), overlapping account searches, invalid durations, an administrator switch during a grant (nothing written; the next grant audited as the new administrator), access checks during grant, removal and renewal, an unstarted removal refused during a check, 101 coordinator grants with removal on the second page, and stale sharing from another tab after withdrawal and resubmission.
- `tests/organization-interest.test.ts` covers path access, navigation, the grant and removal planners, capability validation and the disclosure text.

### Not in 1B

Notifications, messaging, exports, rosters, phone numbers, status changes on requests, appointments, chair designations, scheduling, shifts, skills, hours and workspaces. Links from groups to opportunities shipped in 2A and to events and announcements with C7 (below).

## C7 volunteer associations (milestone 2A)

A volunteer opportunity may name a sponsoring group in `groupId`: a standing committee, or a local group whose `organizationPublicGroups` display is current when the sponsor is chosen or changed. Rules check this on the organizer's save; the sponsor list in `/admin/volunteers/` offers the standing committees and the current public local groups.

- The opportunity detail and the volunteer board show “Sponsored by” with a link to the group's public profile. A local group is named only while its public display is current; otherwise nothing is shown.
- The Related section of a committee profile, and of a local group page, lists that group's published, upcoming opportunities, with remaining places by role (now part of the related activity section below). It reads only public opportunity fields: no registrations, names, drafts, archived records or private group records.
- A coordinator grant, including `review-interest`, does not authorize volunteer management. Creating and staffing opportunities stays with the `volunteer-organizer` and `administrator` website roles.

## Committee related activity (C7)

Completes milestone 1A. Calendar events and announcements may name a related committee or group in the same optional `groupId` field, with the same choices and rule as an opportunity's sponsor. Nothing new is approved, scheduled or published: the field rides on the existing records, editors, roles and audits.

- **Choosing a group.** `/admin/calendar/` (event publishers and administrators) and `/admin/announcements/` (administrators) have a **Related committee or group** picker. Like `/admin/volunteers/`, it uses `src/scripts/group-options.ts`, which offers None, the eleven standing committees and the local groups with a current public display. A saved group whose display has since lapsed stays selectable, labeled as kept.
- **Rules.** `groupSponsorAllowed(data, previousGroupId)` in `firestore.rules`, formerly the volunteer-only `volunteerSponsorAllowed`, now checks opportunities, events and announcements. Any of them may be unrelated, related to a standing committee, or related to a local group whose `organizationPublicGroups` display is current. A save may also keep the group the record already had. `groupId` is in each record's allowed field list. The event publisher and administrator roles and the announcement administrator role are unchanged.
- **Keeping the association.** Status changes (publish, cancel, archive, unpublish), bulk publishing and calendar CSV imports keep the saved `groupId`; the CSV format has no column for it, so the editor is the only place to change it.
- **Committee pages.** `GroupActivity.astro` and `src/scripts/group-activity.ts` replace the volunteer-only section on each standing committee profile and local group page with **Events, announcements and volunteering**:
  - upcoming dates of the group's published or cancelled events (`listGroupCalendarEvents`; repeating events are expanded, past dates dropped, five shown);
  - its live announcements (`listGroupPublicAnnouncementsPage`, the same publish and expiry window as `/updates/`; three shown);
  - its open volunteer opportunities, as before.

  Each list appears only when it has items. One status line summarizes the counts, or says once that nothing is posted. Links to the calendar, announcements and volunteer board are always shown. Without Firebase configured, the section shows only that sentence and the links. The pure helpers are in `src/lib/organization/related-activity.ts`.
- **Detail pages.** An event or announcement page shows **Related committee** with a link to the group's public profile, resolved like an opportunity's sponsor (`resolveSponsor`). A local group is named only while its display is current.
- **Indexes.** `firestore.indexes.json` adds `calendarEvents` (`groupId`, `status`) and `announcements` (`status`, `groupId`, `publishAt` descending, `expiresAt` descending). They take effect only through the gated production Firestore deploy.
- **Tests.** `tests/rules/committee-related-activity.test.ts`, `tests/related-activity.test.ts`, the event, announcement and CSV unit tests, and `tests/browser/committee-activity.spec.ts`. The browser spec covers both editors, the committee page at 390 and 1280 pixels, the detail-page links, and the empty state at 320, 390 and 1280 pixels.
- **Not included.** Notifications to committee followers, committee-only calendars or feeds, coordinator publishing and private committee announcements.

## Milestone 3B: find volunteers access

Milestone 3B adds an eighth capability, `find-volunteers`, on the existing `organizationGrants/{uid}__{groupId}` record. Like every capability it applies only to that group, only while the grant is `active` and unexpired, and only while `organizationSettings/control.enabled` is true. It has no prerequisite, implies no other capability, and no other capability (including `review-interest`) or website role implies it. Website administrators cannot hold grants; the registry extension authorizes administrators separately, under the renewed sharing notice.

- It allows searching members who chose to be found before an opportunity exists, on behalf of the authorized group. Sending invitations still requires an open opportunity taking sign-ups that names this group as its sponsor. It also permits reading and withdrawing that group's invitations. It gives no access to `users/{uid}`, skills profiles, contact choices, registrations, rosters, group records, evidence, audits, other grants or settings, and it does not allow creating or editing opportunities.
- Administrators manage it in **Find volunteers access** on the group page (`/admin/organization/group/?id=…`), the same component and audited, version-checked grant transactions as **Website coordinators**, parameterized by capability: grant (90 days by default, 1 to 400), list (`capabilities array-contains 'find-volunteers'`, 100 per page), renew lapsed access, and remove. Removal drops only `find-volunteers` from a grant that holds other capabilities, and revokes a grant that held only it.
- Revocation, expiry or switching operations off stops search, invitation reads and withdrawal on the next request. Invitations already sent stay with their recipients.
- Access to invitations follows the opportunity's current sponsor as well as the group that sent them. If an organizer moves a date to another group, the former group's searchers lose its invitations at once (even with an active grant), the new group's searchers never see them, and members keep theirs. Nothing is copied or moved.
- Member consent, the searchable copy, invitations and rules are in [ARCHITECTURE.md](ARCHITECTURE.md#skills-search-and-invitations-milestone-3b).

## Milestone 4B: attendance access

Milestone 4B adds a ninth capability, `record-attendance`, on the same terms: one group, an `active`, unexpired grant, and `organizationSettings/control.enabled` true. It has no prerequisite and implies nothing else. Neither `review-interest`, `find-volunteers` nor any other capability implies it. Website volunteer organizers and administrators record attendance through their website role and need no grant.

- It allows reading the confirmed registrations and the attendance of volunteer dates this group sponsors, only once each date has started, and recording or correcting attendance for them. A cancelled registration is readable only when it already has attendance to correct. The attendance page keeps only each member's name, role and sign-up status; registrations hold no email address or telephone number. It never covers the holder's own registration. It gives no access to hours (none are stored), attendance change histories, other cancelled sign-ups, skills profiles, contact choices, invitations, group records, evidence, audits, other grants or settings, and it does not allow creating or editing opportunities.
- Administrators manage it in **Attendance access** on the group page, the same component and audited grant transactions as **Find volunteers access**, with 90 days by default.
- Revocation, expiry, switching operations off or moving the date to another sponsor stops roster reads and recording on the next request, and the attendance page clears the roster. Records already made stay, with their audits.
- Attendance data, rules and pages are in [ARCHITECTURE.md](ARCHITECTURE.md#volunteer-attendance-milestone-4b).

## Leadership directory

`/learn/leadership-directory/` introduces the people who serve the lodge: name and position, a plain-language role description, a suggested point of contact, an optional biography kept apart from the role text, and the role's Moose University pathway. It is readable signed out and reached from the Learning Center's **Committee & officer guidance** group (**Lodge leadership**) and from the organization guide. The editorial brief is `docs/editorial/Leadership-directory-integration.md`.

A directory entry is presentation only. It never appoints anyone, never verifies membership, and is never linked to a website account, role or grant. The named people do not need accounts.

### Sources of the content

| What | Where |
| --- | --- |
| Role text: title, description, “For members”, citation, Moose University link, related links | `src/content/organization/leadership.yaml` (`leadershipRoles` collection). No names. |
| The roster (names, biographies, portraits) | `organizationPublicLeaders/{slot}`, published from administrator drafts |
| The retired static roster | `src/content/organization/leadership-roster.yaml` (`leadershipRoster`), kept empty; used only to roll back to `static` |
| Which roster the page shows | `leadershipRosterSource` in `src/lib/leadership/config.ts` |
| Article text that applies to every roster (appointed roles, committee leadership, sources, labels) | `src/content/articles/leadership-directory.md` |

There is one roster at a time. The directory uses the `live` release:

- The page HTML and the search index carry role text only.
- `src/scripts/leadership-directory.ts` fills names, biographies and portraits from the published records.
- Emulator builds always use `live`.

The `static` release, which rendered names from `leadership-roster.yaml` without portraits, is retired, and that file is empty. Rolling back to it needs a reviewed roster restored there in the same pull request.

Seats are stable presentation keys: `president`, `vice-president`, `administrator`, `treasurer`, `chaplain`, `junior-past-president`, `trustee-a`, `trustee-b`, `trustee-c` and `social-quarters-manager`. Trustee letters only order the cards; they carry no one-, two- or three-year meaning, and no named Trustee is given a term. A seat with no published entry shows the role text alone: no vacancy notice, total or badge. Sergeant-at-Arms and the optional Inner and Outer Guard are described in the article as appointed roles without names. Committee chairs are not part of the directory. Social Quarters Manager is listed under **Lodge operations**, not the Board.

### Records

- `organizationLeaders/{slot}` is the private draft: `personRef` (opaque, new for each person, never an account), `displayName`, the optional biography fields `service`, `recognition`, `professional`, `community` and `civic`, the portrait reference (`portraitId`, `portraitFormat`, `portraitAlt`, `portraitPermission`), `publishedVersion`, `version`, `lastAuditId` and `updatedAt`. Administrators only.
- `organizationPublicLeaders/{slot}` is the public copy: `slot`, `displayName`, the five biography fields, `portraitPath` and `portraitAlt`. Nothing else: no person reference, versions, timestamps, permission flags or audit data.
- Every draft write is version-checked and paired with an `organizationAudits` entry (`targetType: 'leader'`, `groupId: null`, field names only). Reason codes: `initial-record` (create or import), `correction` (text and photo edits), `term-change` (a different person) and `publication-review` (publish and unpublish).
- Writes need the administrator role and `organizationSettings/control.enabled`, like every organization record, and `organizationDb()` refuses Hosting preview domains.

### Rules

- A draft changes one version at a time and only with its new audit.
- Changing `personRef` requires an empty biography and no portrait, so a predecessor's details never carry over. **Replace person** also unpublishes the predecessor in the same write.
- A portrait needs a description and confirmed display permission.
- `publishedVersion` either stays where it was (unpublished changes), becomes the new version with an exact public copy in the same write (publish), or becomes null with the public copy deleted (unpublish). The public copy cannot be written or deleted any other way.

### Portraits

Portraits are optional and stored in Cloud Storage (`storage.rules`):

| Path | Who |
| --- | --- |
| `leadershipPortraits/staging/{slot}/{personRef}/{id}.{webp,jpg}` | Administrators read, upload and delete. Upload needs the draft's current `personRef`. |
| `leadershipPortraits/public/{slot}/{personRef}/{id}.{webp,jpg}` | Anyone may read it while `organizationPublicLeaders/{slot}.portraitPath` names it. Administrators copy the draft's current portrait here when publishing. |

Nothing is listable, files are capped at 1 MB with a matching WebP or JPEG content type, and everything else is denied. Neither a portrait the draft still names nor one that is published can be deleted.

The administrator's browser does the processing (`src/lib/leadership/portrait-processing.ts`):

1. It accepts JPEG, PNG or WebP up to 15 MB, identified by the file's bytes, never its name or claimed type. SVG and everything else are refused.
2. It decodes the photo, requiring 240 to 8,000 pixels on each side.
3. It crops to 4:5 with adjustable position and zoom, and redraws at 480 × 600 as WebP, or JPEG where the browser cannot encode WebP.

Only the redrawn image is uploaded, so the original file and its EXIF and GPS data never leave the device. Image bytes never go into Firestore, and portraits never come from third-party URLs. Public URLs carry no download token, so Storage rules decide every read.

Publishing copies the staged portrait to its public path and then writes the draft and public copy together. Replacing a photo, removing it, unpublishing or replacing the person returns the objects that are no longer referenced, and the screen deletes them. Until that cleanup runs, the rules already refuse to serve them. With no photo, the card shows the name and role and no image. A portrait that fails to load is removed from the card.

### Administrator screen

`/admin/leadership/` is for administrators only. It lists the ten seats with each one's state: no entry, not published, published, or changes not published. For each seat an administrator can:

- create an entry, or edit the name and the five biography fields. Contact details, links and markup are refused.
- replace the person.
- choose or take a photo. The phone file picker offers the camera. The screen then lets you position and zoom the photo, describe it, confirm the person's permission, and confirm or cancel, with progress and error messages.
- edit the photo description or remove the photo.
- preview the public card.
- publish or unpublish, each with a confirmation.

Each control group has its own status line, which shows:

- upload percentage, saving and publishing steps (checking, copying the photo, updating the directory);
- the result.

Access is rechecked when the tab becomes visible again, for example on returning from the phone photo picker, and every 15 seconds. While a recheck is pending, the workspace is invisible and inert but keeps its layout, so the page keeps its scroll position and focus returns to the field in use. Losing access still removes the workspace. After a photo is chosen, saved or fails, the Photo section is scrolled back into view if it moved.

A failure is shown beside the control that caused it. For a Storage failure, the message names the step and the Firebase code (`src/lib/leadership/errors.ts`). The preview says when the saved photo cannot be loaded instead of silently showing a card without it, and **Try again** reloads it without reloading the page. A failed photo copy publishes nothing.

Wording follows the roster release (`src/lib/leadership/admin-messages.ts`). With `live`, messages say the public directory shows the entry. If the release is ever rolled back to `static`, a note at the top explains that publishing prepares entries for the live directory and that the public page keeps the reviewed roster, without photos. No message then claims the public page shows a published entry or photo.

### Initial publication

With no drafts and a non-empty `leadership-roster.yaml`, **Import reviewed roster** creates unpublished drafts from it. Seats that already have a draft are left alone. Nothing is seeded automatically or published by importing. With the roster retired, the import is not offered; new seats start with **Create entry**. The production sequence, after Scott approves each step:

1. Enable Cloud Storage, deploy `storage.rules` and apply the bucket CORS policy ([DEPLOYMENT.md](DEPLOYMENT.md#leadership-portraits-cloud-storage-requires-approval)).
2. Set `organizationSettings/control.enabled` with the Admin SDK, and build with `PUBLIC_ORGANIZATION_OPERATIONS=true`.
3. On `/admin/leadership/`, import the reviewed roster, add any approved photos, review each preview and publish each entry.
4. Change `LEADERSHIP_ROSTER_RELEASE` to `live`, and remove the names and biographies from `leadership-roster.yaml`, in one pull request.

Steps 1 and 2 were completed on 23 December 2026, and the bucket CORS policy was applied on 24 December 2026 ([DEPLOYMENT.md](DEPLOYMENT.md#portrait-storage-cors-requires-approval)). Step 4 releases the live directory and retires the static roster. It is merged only after every reviewed entry, and each approved photo, is published and its public record and portrait are checked.

### Tests

- Unit: `tests/leadership-directory.test.ts`.
- Rules: `tests/rules/leadership-directory.test.ts` covers Firestore and Storage. Its cases include:
  - signed-out reads;
  - administrator-only drafts, audits and uploads;
  - forged public copies;
  - replacing a person;
  - rejected types and sizes;
  - unlisted staging;
  - portraits served only while published, and cleanup;
  - adding a photo to a seat already published without one, and a failed photo copy that names the step and code and publishes nothing.
- Unit: `tests/leadership-errors.test.ts` covers the photo error messages, and `tests/leadership-admin-messages.test.ts` covers the static and live wording.
- Browser: `tests/browser/leadership-directory.spec.ts` covers:
  - signed-out reading at 320 and 1280 pixels;
  - importing, editing, uploading and publishing at 1280 pixels, including a check that an EXIF marker never reaches Storage;
  - removing a photo and the no-photo card at 320 pixels;
  - replacing a person at 390 pixels;
  - rejected uploads on a 390-pixel phone;
  - a blocked photo download, as a bucket without CORS causes, reported beside the preview and **Publish** with nothing published, then **Try again** loading the preview without a page reload and a successful publish;
  - save feedback beside the form;
  - on a 390-pixel phone, choosing, replacing and saving a photo, and an access recheck on returning from the picker, keep the Photo section in view without dropping to the footer;
  - access by other roles and with the control switched off.

## Integration points reserved for later phases

Each is a seam the Phase A, B4, and B5a designs leave open.

| Later need | Where it attaches |
| --- | --- |
| Positions, assignments, vacancies (B5b) | Existing B4 adapter methods and seat locks; no screens yet |
| Grant editor and audits UI (B5c) | `organizationGrants` / `organizationAudits`; administrators only for audits |
| A sanitized local summary per committee (B6) | Milestone 1A’s `organizationPublicGroups` display already renders an approved summary in the profile’s “At Lacey Moose Lodge #1907” section. Richer projections (`LocalCommitteeInformation` in `types.ts`) stay with B6. |
| Recognized local committees and initiatives (B6) | Listed on the committee directory through the 1A display. The organization chart’s `local-groups` node still says none are listed until B6. |
| Group links on calendar events and announcements (C7) | Group ids from `standingCommitteeIds` and `local-` ids are the stable keys. Volunteer opportunities already use them (`groupId`, milestone 2A) and appear in the profile’s “Related” section. |
| Private expressions of interest (C8) | Shipped in milestone 1A: `organizationInterests`, read against `organizationPublicGroups`. Coordinator review attaches in 1B. |
| Service outcomes and summaries (D9) | Would key on group ids and existing volunteer opportunities. Not modeled in B4. |
| Skills search and invitations (3B) | Shipped in milestone 3B through the separate `find-volunteers` capability and a consented, minimal searchable copy; the 3A profile documents stay owner-only. See [Milestone 3B](#milestone-3b-find-volunteers-access). |
| Attendance (4B) | Shipped in milestone 4B through the separate `record-attendance` capability, for the sponsoring group's started dates only. See [Milestone 4B](#milestone-4b-attendance-access). |

Later phases also depend on decisions the plan lists as release gates: who can authenticate local claims, which Trustee structure and bylaws apply, who owns each review queue, and what retention and publication approvals exist.
