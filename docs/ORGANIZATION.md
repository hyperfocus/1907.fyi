# Organization and committee guides

This document covers the educational organization model behind `/get-involved/committees/`, the eleven committee profiles, and `/learn/organization/`. It is Phase A of the organization plan. Phases B–D (assignments, intake, service records, notifications) are not implemented. See [Integration points reserved for later phases](#integration-points-reserved-for-later-phases).

## Decision

**Educational definitions live in git. Local facts do not live anywhere yet.**

- What the General Laws and the handbook say about committees, offices and their relationships is static, reviewed content. It is the same for every lodge, so it ships in the build and works signed out and offline.
- Local facts (who chairs a committee at Lacey, recruitment, recognized local groups, assignments) are operational data with privacy and authority questions that Phase B has to answer first. The site stores none of them. Pages render a fixed “this site does not publish rosters” state instead.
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
- Never add names, current assignments, vacancies, recruitment status, local groups, nominations or election material. `local-groups` stays “None are listed” until a local committee or initiative has documented authorization and Scott approves publishing it.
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

## Integration points reserved for later phases

None of these exist yet. Each is a seam the Phase A design leaves open.

| Later need | Where it attaches |
| --- | --- |
| A sanitized local summary per committee (“chair information not published,” approved notes) | `LocalCommitteeInformation` in `types.ts`. The profile’s “At Lacey Moose Lodge #1907” section is where it renders. Without it, that section shows the no-roster text. |
| Recognized local committees and initiatives | The `local-groups` node and the special-committees tier on the chart. A future operational group would render there only after documented authorization. |
| Group links on calendar events, volunteer opportunities and announcements | Committee ids from `standingCommitteeIds` are the stable keys. The profile’s “Related” section already reserves the spot (“Committee-specific dates and tasks are not linked on this site yet”). |
| Private expressions of interest | The directory card and the profile’s “How you can help” section. Today they link only to `/volunteer/` and `/calendar/`. |
| Assignments, positions and grants | The plan’s proposed Firestore paths (`organizationGroups`, `organizationPositions`, `organizationAssignments`, `organizationDirectory`, `organizationGrants`, `organizationAudits`, and others) would key on the same committee and role ids. Firestore rules still deny all of them. |

Phase B also depends on decisions the plan lists as release gates: who can authenticate local claims, which Trustee structure and bylaws apply, who owns each review queue, and what retention and publication approvals exist.
