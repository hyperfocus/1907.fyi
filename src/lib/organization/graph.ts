import type { CommitteeData, OrganizationRelationship, OrganizationRole, Statement } from '../schemas';
import { citationSourceIds, citationSources, type Citation } from './sources';
import {
  relationshipPassiveLabels,
  relationshipTypeLabels,
  standingCommitteeIds,
  type OrganizationGroup,
  type StandingCommitteeId,
  type TrusteeModel,
} from './types';

export const committeesHref = '/get-involved/committees/';
export const organizationHref = '/learn/organization/';

export function committeeHref(id: string): string {
  return `${committeesHref}${id}/`;
}

/** Saved-item source id for a committee profile. Prefixed so it cannot collide with an article slug. */
export function committeeSaveId(id: string): string {
  return `committee-${id}`;
}

export interface CommitteeItem {
  id: StandingCommitteeId;
  href: string;
  data: CommitteeData;
}

/** A box on the chart and an entry in the directory: an office, a body, or a committee. */
export interface OrganizationNode {
  id: string;
  name: string;
  group: OrganizationGroup;
  summary: string;
  href?: string;
  /** Present for roles defined in roles.yaml; committees link to their profile instead. */
  role?: OrganizationRole;
  committee?: CommitteeItem;
}

export interface OrganizationModel {
  nodes: OrganizationNode[];
  relationships: OrganizationRelationship[];
  committees: CommitteeItem[];
}

export function isStandingCommitteeId(id: string): id is StandingCommitteeId {
  return (standingCommitteeIds as readonly string[]).includes(id);
}

/** Every relationship endpoint must exist, so the chart can never draw a link to nothing. */
export function relationshipProblems(nodeIds: Iterable<string>, relationships: OrganizationRelationship[]): string[] {
  const ids = new Set(nodeIds);
  const problems: string[] = [];
  for (const relation of relationships) {
    for (const end of [relation.from, relation.to]) {
      if (!ids.has(end)) problems.push(`Relationship "${relation.id}" refers to unknown role "${end}".`);
    }
  }
  return problems;
}

/** Combines roles, committees, and relationships into one graph, rejecting dangling links. */
export function buildOrganization(
  roles: OrganizationRole[],
  relationships: OrganizationRelationship[],
  committees: CommitteeItem[],
): OrganizationModel {
  const nodes: OrganizationNode[] = [
    ...roles.map((role) => ({
      id: role.id,
      name: role.name,
      group: role.group,
      summary: role.summary,
      href: role.guideHref,
      role,
    })),
    ...committees.map((committee) => ({
      id: committee.id,
      name: committee.data.name,
      group: 'committees' as const,
      summary: committee.data.summary,
      href: committee.href,
      committee,
    })),
  ];
  const problems = relationshipProblems(
    nodes.map((node) => node.id),
    relationships,
  );
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return { nodes, relationships, committees };
}

export function nodeById(model: OrganizationModel, id: string): OrganizationNode {
  const node = model.nodes.find((item) => item.id === id);
  if (!node) throw new Error(`Unknown organization role "${id}".`);
  return node;
}

export interface ChartConnector {
  id: string;
  direction: 'down' | 'up';
  label: string;
  relationships: string[];
}

/** Lines between chart tiers. Each lists the relationships it draws. */
export const chartConnectors: ChartConnector[] = [
  {
    id: 'membership-elects',
    direction: 'down',
    label: 'Elects the officers and, after the Board nominates, the Administrator',
    relationships: [
      'membership-elects-president',
      'membership-elects-vice-president',
      'membership-elects-chaplain',
      'membership-elects-treasurer',
      'membership-elects-trustees',
      'membership-elects-administrator',
    ],
  },
  {
    id: 'board-reports',
    direction: 'up',
    label: 'Reports after each Board meeting. Board decisions bind the lodge only when the lodge concurs',
    relationships: ['board-reports-to-membership'],
  },
  {
    id: 'president-appoints',
    direction: 'down',
    label: 'The President appoints',
    relationships: [
      'president-appoints-sergeant-at-arms',
      'president-appoints-inner-guard',
      'president-appoints-outer-guard',
      'president-appoints-committee-chairs',
    ],
  },
  {
    id: 'committees-report',
    direction: 'up',
    label: 'Committees report regularly to the Board and the lodge (handbook guidance)',
    relationships: ['committees-report-to-board'],
  },
];

/** Relationships the committees panel states in its header. */
export const committeePanelRelationships = ['president-serves-on-committees', 'president-requires-committee-reports'];

/** Board membership is drawn by placing the officers inside the Board panel. */
export function boardMembershipRelationships(relationships: OrganizationRelationship[]): string[] {
  return relationships.filter((relation) => relation.type === 'serves-on' && relation.to === 'board-of-officers').map((relation) => relation.id);
}

export interface ChartChip {
  relationshipId: string;
  text: string;
  model?: TrusteeModel;
}

/** Nodes drawn as panels or tiers; links to them are shown on the other end only. */
const chipFreeNodes = new Set(['president', 'lodge-membership', 'board-of-officers', 'standing-committees']);

/** Short connection labels for links the chart cannot draw as a line. */
export function chartChips(model: OrganizationModel): Map<string, ChartChip[]> {
  const drawn = new Set([
    ...chartConnectors.flatMap((connector) => connector.relationships),
    ...committeePanelRelationships,
    ...boardMembershipRelationships(model.relationships),
  ]);
  const chips = new Map<string, ChartChip[]>();
  const add = (nodeId: string, chip: ChartChip) => chips.set(nodeId, [...(chips.get(nodeId) ?? []), chip]);
  for (const relation of model.relationships) {
    if (drawn.has(relation.id)) continue;
    const from = nodeById(model, relation.from);
    const to = nodeById(model, relation.to);
    if (!chipFreeNodes.has(from.id)) {
      const text =
        relation.type === 'presides-in-absence' ? relation.label : `${relationshipTypeLabels[relation.type]} ${to.name}`;
      add(from.id, { relationshipId: relation.id, text, model: relation.model });
    }
    if (!chipFreeNodes.has(to.id) && relation.type !== 'presides-in-absence') {
      add(to.id, { relationshipId: relation.id, text: `${relationshipPassiveLabels[relation.type]} ${from.name}`, model: relation.model });
    }
  }
  return chips;
}

/** Link to the cited page in the official PDF. General Laws printed pages are offset by five. */
export function citationHref(citation: Citation): string {
  const firstPage = Number(citation.pages.split('–')[0]);
  const pdfPage = citation.source === 'general-laws-2025' ? firstPage + 5 : firstPage;
  return `${citationSources[citation.source].url}#page=${pdfPage}`;
}

/** Unique citations across statements, for the page-level Sources list. */
export function collectCitations(statements: Statement[]): Citation[] {
  const seen = new Map<string, Citation>();
  for (const statement of statements) {
    for (const cite of statement.cite) {
      seen.set(`${cite.source}|${cite.section ?? ''}|${cite.pages}`, cite);
    }
  }
  return [...seen.values()];
}

export function committeeStatements(data: CommitteeData): Statement[] {
  return [
    data.chairSelection,
    data.composition.summary,
    ...data.qualifications.chair,
    ...data.qualifications.members,
    ...data.responsibilities,
    ...data.activities,
    ...data.requirements,
    ...data.reporting,
  ];
}

/** Sources list entries: one per document, noting the sections and pages a page cites. */
export function sourcesFor(citations: Citation[]) {
  return citationSourceIds.flatMap((source) => {
    const cites = citations.filter((cite) => cite.source === source);
    if (cites.length === 0) return [];
    const meta = citationSources[source];
    const parts = [
      ...new Set(cites.map((cite) => (cite.section ? `§${cite.section}` : `${cite.pages.includes('–') ? 'pp.' : 'p.'} ${cite.pages}`))),
    ];
    const sorted = parts.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return [
      {
        title: meta.title,
        publisher: meta.publisher,
        url: meta.url,
        note: `${meta.role} Cited here: ${sorted.join(', ')}.`,
      },
    ];
  });
}
