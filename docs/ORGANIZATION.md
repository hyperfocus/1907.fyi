# Organization and committee guides

This document covers the educational organization model behind `/get-involved/committees/`, the eleven committee profiles, and `/learn/organization/` (Phase A), and the private operational data foundation for positions, assignments and local groups (Phase B4, [below](#phase-b4-operational-data-foundation)). Phases B5–D (administrative screens, publication, associations, intake, service records) are not implemented. See [Integration points reserved for later phases](#integration-points-reserved-for-later-phases).

## Decision

**Educational definitions live in git. Local facts live in private Firestore records that nothing publishes yet.**

- What the General Laws and the handbook say about committees, offices and their relationships is static, reviewed content. It is the same for every lodge, so it ships in the build and works signed out and offline.
- Local facts (who chairs a committee at Lacey, recruitment, recognized local groups, assignments) are operational data. Phase B4 adds private, audited Firestore collections for them, switched off by default. No page reads them, nothing is public, and the repository seeds no records. Pages still render the fixed “this site does not publish rosters” state.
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
- Use `general-laws` only for text the General Laws state. Use `handbook` for the 2023 handbook. Use `editorial` for ideas from this site; those need no citation.
- Add a relationship only when a source states it, and cite that source. Use `model` when the rule depends on the Trustee structure.
- Never add names, current assignments, vacancies, recruitment status, local groups, nominations or election material to git. Those are operational records (Phase B4) and stay private. `local-groups` stays “None are listed” until a local committee or initiative has documented authorization and Scott approves publishing it.
- Related articles must be published. Do not link drafts such as `committee-meetings`.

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

## Phase B4: operational data foundation

Phase B4 adds the private data layer for organizational management: contracts, rules, indexes, an adapter and tests. It has no screens, publishes nothing, sends nothing and creates no production data. Scott explicitly authorized it as the next increment after Phase A.

### Principles

- **Website permission is not lodge authority.** A role or grant says who may operate this website. It never appoints anyone, never verifies Moose membership, and never makes a record official. Google sign-in identifies a website account only.
- **Nothing is inferred.** No rule or function creates an appointment, vacancy, committee membership or recognition from silence, a name match, a missing record or a recruitment setting. Every state change is an explicit, audited action by a named website account.
- **Private by default.** Every collection is readable only by website administrators and, for one group, by holders of an active grant for it. Anonymous visitors, members, volunteer organizers and event publishers read nothing. Assignments start `publication: private`. A linked member cannot read their own assignment yet (that is B6).
- **No second copy of governing text.** The eleven standing committee definitions stay in `src/content/committees/`. A Firestore group document for a standing committee holds only local operational configuration keyed to the same id. It cannot carry a name, and its recognition is fixed at `established-by-general-laws`.
- **History is never overwritten.** Deletes are refused on every collection. Terms end; mistakes are voided and superseded by a new record. An ended term may change only its publication status and review date.
- **Default off, twice.** Browser builds expose the adapter only when `PUBLIC_ORGANIZATION_OPERATIONS=true` (`organizationPersistenceAvailable()`), and Firestore rules refuse every write until `organizationSettings/control` has `enabled: true`. Browser clients can never write that document; only the Admin SDK can. Preview domains cannot write either (`assertOperationalMutationsAllowed`).

### Collections

All names are new. Ids are stable lowercase keys that survive renames.

| Path | Holds | Who reads | Who writes |
| --- | --- | --- | --- |
| `organizationSettings/control` | `enabled` flag for all organization writes | Administrators | Admin SDK only |
| `organizationSettings/lodge` | Trustee structure (`unknown`, `three-trustees`, `one-trustee`), its verification and evidence, and a counter of current Trustee-dependent assignments | Administrators | Administrators |
| `organizationGroups/{groupId}` | Classification, recognition, operating status, recruitment configuration, local summary (500 characters, plain text, no contact details), verification, review date, evidence ids, publication status | Administrators; active grant for the group | Administrators; coordinators with `manage-group-config` (summary, recruitment, review date and evidence only) |
| `organizationPositions/{positionId}` | Seat identity separate from the holder: scope (`board`, `appointed-office`, `group`), role key, capacity, Trustee model, selection method, term rule, status | Administrators; grant for the group | Administrators |
| `organizationAssignments/{assignmentId}` | Position, opaque `personRef`, holder name, optional verified `accountUid`, selection method, decision and effective dates, expected end, status, end reason, verification, evidence ids, publication, `supersedesId` | Administrators; grant for the group | Administrators; coordinators with `manage-group-assignments` may propose, edit and void unverified proposals only |
| `organizationSeats/{seatId}` | Transaction lock: `currentAssignmentId` and `openVacancyId` for one seat | Administrators | Administrators, only together with the matching assignment or vacancy change |
| `organizationVacancies/{vacancyId}` | An explicitly recorded vacancy on a single-holder seat, its verification, evidence and review date | Administrators; grant for the group | Administrators |
| `organizationEvidence/{evidenceId}` | A locator for where a fact can be checked (kind, 200-character locator, observed date, review date). Never minutes, scans or document contents. Append-only; corrections supersede | Administrators; grant for the group | Administrators; coordinators with `record-evidence` |
| `organizationGrants/{uid}__{groupId}` | Scoped capabilities for one account and one group, expiry (at most 400 days), status | Administrators; the grant holder (own grants only) | Administrators |
| `organizationAudits/{auditId}` | Append-only: action, target, group, actor uid, server time, versions, statuses, changed field names, reason code. No names, contacts, narrative or values | Administrators; grant for the group | Created only in the same write as the change it describes |

Position ids are deterministic: `office--{roleKey}` for Board and appointed offices, `{groupId}--{chair|member|coordinator}` for group roles. Single seats use the position id as the seat id; multi-member seats use `{positionId}__{personRef}`, which blocks the same person from holding two current records in one role. Local group ids start with `local-`, so a proposal can never take a standing committee id.

Code: `src/lib/organization/operations/types.ts` (contracts and ids), `lifecycle.ts` (validation and transitions mirrored by the rules), `permissions.ts` (grant evaluation), and `src/lib/firebase/organization.ts` (transactional adapter). Every adapter write re-reads the record in a transaction, rejects a stale `version`, and writes the record and its audit together; activation and release also move the seat lock and the Trustee counter in the same transaction.

### Permission matrix

“Grant” means an active, unexpired `organizationGrants` document for that group. Any grant lets the holder read the group’s private records. Site roles are unchanged: event publishers and volunteer organizers inherit nothing in this domain.

| Action | Anonymous | Member | Organizer / publisher | Grant, no capability | `manage-group-config` | `manage-group-assignments` | `record-evidence` | Administrator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Read the group’s records and audits | – | – | – | Own group | Own group | Own group | Own group | All |
| Edit summary, recruitment, review date, evidence list | – | – | – | – | Own group | – | – | Yes |
| Change recognition, verification, publication, operating status | – | – | – | – | – | – | – | Yes |
| Create or retire positions | – | – | – | – | – | – | – | Yes |
| Propose, edit or void an unverified proposal | – | – | – | – | – | Own group | – | Yes |
| Verify, activate, end or void a current assignment | – | – | – | – | – | – | – | Yes, never for an assignment linked to their own account |
| Record or close vacancies | – | – | – | – | – | – | – | Yes |
| Record evidence | – | – | – | – | – | – | Own group | Yes |
| Set the Trustee structure | – | – | – | – | – | – | – | Yes |
| Grant or revoke access | – | – | – | – | – | – | – | Yes, to other non-administrator accounts only |
| Board and appointed offices | – | – | – | – | – | – | – | Yes |

Grants cannot be self-issued, cannot be edited by their holder, cannot target an administrator, and lapse at `expiresAt` without any job running. A coordinator can never verify, so a proposal always needs a second person.

### Lifecycle transitions

| Record | Transitions | Guards |
| --- | --- | --- |
| Group recognition | `not-sought → proposed → under-review → recognized / declined / deferred`; `deferred → under-review / not-sought`; `declined → proposed / not-sought`; `recognized → ended` | Standing committees stay `established-by-general-laws`. `recognized` needs verified evidence. A local or special committee is `active` only when recognized; an ended one is inactive or archived. A member-led initiative may be active with any recognition, including `not-sought` or `declined`. Classification never changes. |
| Group operation | `active`, `paused`, `inactive`, `archived` (terminal) | Standing committees stay `active`. Recruitment opens only for an active group with at least one mode. Loss Prevention never recruits a general chair. Publication `approved` needs verification. |
| Position | `active → retired` (terminal) | Structure fields never change. A single seat cannot retire while held. |
| Assignment | `proposed → current / voided`; `current → ended / voided`; `ended` changes publication only; `voided` terminal | `current` needs `verified`, a verified date, evidence, the seat lock, no open vacancy on the seat, and the Trustee check. `ended` needs an end date and a documented reason. Holder, dates and selection are fixed once current. Proposals stay private. Publication `approved` needs a verified current term; an approval may carry into the ended term or be withdrawn, but an ended term cannot be newly approved. |
| Vacancy | `recorded → open / withdrawn`; `open → closed / withdrawn`; terminal after | Single-holder seats only. `open` needs explicit verification, evidence and a review date, and locks the seat; it fails while the seat is held. Never publishable. |
| Trustee structure | `unknown ↔ three-trustees ↔ one-trustee` | A known structure needs verification and evidence. It can change only when no current Trustee-dependent assignment exists. |
| Grant | `active ↔ revoked` | Renewal sets a new expiry within 400 days. Revocation is immediate. |

**Trustee-dependent seats** are the Trustee offices (`trustee-1` to `trustee-3` under three Trustees, `trustee` under one) and every Loss Prevention position (General Laws §33.1, pp. 51–52; §40.3, p. 70). While the structure is unknown or unverified, none of them can become current. A seat for the other structure cannot become current either. The Loss Prevention chair is `by-virtue-of-office`. Office selection methods follow the cited sections in `roles.yaml` (for example, the Administrator is nominated and elected under §36.1, and appointed officers are appointed by the President under §35.4).

### Enabling it later

1. Merge only after review. Merging to `main` deploys these additive rules and indexes with the next release (see [DEPLOYMENT.md](DEPLOYMENT.md)). With no control document, every organization write is refused and nothing is readable except by administrators, so there is nothing to read.
2. Scott creates `organizationSettings/control` with `enabled: true` using the Admin SDK, only after B5 exists and the release-gate decisions below are made.
3. A build sets `PUBLIC_ORGANIZATION_OPERATIONS=true`.

To switch it off again, set `enabled: false`. Reads and audit history stay available to administrators.

### Outstanding design questions

- **Holder identity.** Assignments store a private holder name and an opaque `personRef`; there is no people collection, to avoid a membership directory. B5 needs a way to reuse a `personRef` for the same person across terms without name matching. Is an administrator-chosen reference enough?
- **Qualification checks.** Rules enforce seat conflicts, Trustee structure and lifecycle. They do not check cross-seat qualifications (the Chaplain cannot chair Financial Review, the Moose Legion chair must be a Legionnaire, committee sizes). Should B5 enforce those in the verifier workflow or in a server operation?
- **Coordinator scope.** Should a coordinator be able to end a current term or record a vacancy in their own group, or should those stay with administrators as now?
- **Seat history for multi-member roles.** Retiring a multi-member position does not check for current members, because rules cannot query. B5 should block it in the interface or with a counter.
- **Self-view.** Should a member with a verified `accountUid` see their own assignment in My 1907 (plan B6 `assignmentViews`), and who approves the link?
- **Retention.** How long are voided proposals, revoked grants and superseded evidence kept, and who approves redaction?
- **Release gates from the plan** still apply before any local claim: which bylaws and Trustee structure apply, who can authenticate them, and who owns each review queue.

## Integration points reserved for later phases

Each is a seam the Phase A and B4 designs leave open.

| Later need | Where it attaches |
| --- | --- |
| Administrative screens (B5) | `src/lib/firebase/organization.ts` already provides the transactional writes, stale-version checks and paged reads. Add an `adminRoutes` entry and a scoped navigation for grant holders. |
| A sanitized local summary per committee (B6) | `LocalCommitteeInformation` in `types.ts`, built only from records with `publication: approved` and a current review date, through a separate public projection. The profile’s “At Lacey Moose Lodge #1907” section is where it renders. Without it, that section shows the no-roster text. |
| Recognized local committees and initiatives (B6) | `organizationGroups` with `local-` ids, rendered on the `local-groups` node only after recognition evidence and publication approval. |
| Group links on calendar events, volunteer opportunities and announcements (C7) | Group ids from `standingCommitteeIds` and `local-` ids are the stable keys. The profile’s “Related” section already reserves the spot. |
| Private expressions of interest (C8) | `recruitment` on each group (status, modes, dates) is the configuration intake would read. Today profiles link only to `/volunteer/` and `/calendar/`. |
| Service outcomes and summaries (D9) | Would key on group ids and existing volunteer opportunities. Not modeled in B4. |

Later phases also depend on decisions the plan lists as release gates: who can authenticate local claims, which Trustee structure and bylaws apply, who owns each review queue, and what retention and publication approvals exist.
