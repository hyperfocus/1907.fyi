import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import {
  boardMembershipRelationships,
  buildOrganization,
  chartChips,
  chartConnectors,
  citationHref,
  committeeHref,
  committeePanelRelationships,
  relationshipProblems,
  type CommitteeItem,
} from '../src/lib/organization/graph';
import { citationProblem, formatCitation } from '../src/lib/organization/sources';
import { standingCommitteeIds, trusteeModels, type StandingCommitteeId } from '../src/lib/organization/types';
import {
  committeeSchema,
  organizationRelationshipSchema,
  organizationRoleSchema,
  type CommitteeData,
  type OrganizationRelationship,
  type OrganizationRole,
} from '../src/lib/schemas';

const root = process.cwd();
const committeeDir = path.join(root, 'src', 'content', 'committees');

function readYaml(file: string): unknown[] {
  return matter(`---\n${readFileSync(path.join(root, file), 'utf8')}\n---\n`).data as unknown[];
}

const committeeFiles = readdirSync(committeeDir).filter((file) => file.endsWith('.md'));
const committees: CommitteeItem[] = committeeFiles.map((file) => {
  const id = path.basename(file, '.md') as StandingCommitteeId;
  const parsed = committeeSchema.safeParse(matter(readFileSync(path.join(committeeDir, file), 'utf8')).data);
  if (!parsed.success) throw new Error(`${file}: ${JSON.stringify(parsed.error.issues)}`);
  return { id, href: committeeHref(id), data: parsed.data as CommitteeData };
});
const roles = readYaml('src/content/organization/roles.yaml').map((raw) => organizationRoleSchema.parse(raw) as OrganizationRole);
const relationships = readYaml('src/content/organization/relationships.yaml').map(
  (raw) => organizationRelationshipSchema.parse(raw) as OrganizationRelationship,
);
const committee = (id: StandingCommitteeId) => committees.find((item) => item.id === id)!.data;

function publishedArticleSlugs(): Set<string> {
  const slugs = new Set<string>();
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md') && matter(readFileSync(full, 'utf8')).data.draft === false) {
        slugs.add(path.basename(entry.name, '.md'));
      }
    }
  };
  walk(path.join(root, 'src', 'content', 'articles'));
  return slugs;
}

describe('standing committee profiles', () => {
  it('has exactly one profile for each General Laws §35.5 committee', () => {
    expect(committees.map((item) => item.id).sort()).toEqual([...standingCommitteeIds].sort());
  });

  it('publishes every profile with a verification date and a unique display order', () => {
    for (const item of committees) {
      expect(item.data.draft, item.id).toBe(false);
      expect(item.data.verifiedDate, item.id).toBeTruthy();
    }
    expect(committees.map((item) => item.data.order).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('cites §35.5 on every profile', () => {
    for (const item of committees) {
      const cited = item.data.requirements.flatMap((statement) => statement.cite.map((cite) => cite.section));
      expect(cited, item.id).toContain('35.5');
    }
  });

  it('flags the committees whose membership the General Laws set', () => {
    const special = committees.filter((item) => item.data.specialRules).map((item) => item.id).sort();
    expect(special).toEqual(['application-review', 'financial-review', 'loss-prevention', 'moose-legion']);
  });

  it('describes both Trustee structures for Loss Prevention', () => {
    const variants = committee('loss-prevention').composition.variants;
    expect(variants.map((variant) => variant.model).sort()).toEqual([...trusteeModels].sort());
    expect(variants.find((variant) => variant.model === 'three-trustees')?.text).toContain('One Year Trustee');
    expect(variants.find((variant) => variant.model === 'one-trustee')?.text).toContain('two members appointed by the President');
  });

  it('keeps the Financial Review and Moose Legion composition rules', () => {
    expect(committee('financial-review').composition.summary.text).toContain('Chaplain');
    expect(committee('financial-review').qualifications.chair[0].text).toContain('cannot be the Chaplain');
    expect(committee('moose-legion').qualifications.members[0].text).toContain('active member of the Moose Legion');
  });

  it('records where the handbook and General Laws differ, deferring to the General Laws', () => {
    const differences = committees.flatMap((item) => item.data.differences.map((difference) => ({ id: item.id, difference })));
    expect(differences.map((entry) => entry.id).sort()).toEqual(['application-review', 'financial-review', 'loss-prevention']);
    for (const { difference } of differences) {
      const sources = new Set(difference.cite.map((cite) => cite.source));
      expect(sources).toEqual(new Set(['general-laws-2025', 'handbook-2023']));
    }
  });

  it('links only to published articles and existing committees', () => {
    const published = publishedArticleSlugs();
    for (const item of committees) {
      for (const slug of item.data.relatedArticles) expect(published.has(slug), `${item.id} → ${slug}`).toBe(true);
      for (const id of item.data.relatedCommittees) {
        expect(id).not.toBe(item.id);
        expect(standingCommitteeIds).toContain(id);
      }
    }
  });

  it('never publishes names, rosters, or election material', () => {
    const banned = [/\bnominat/i, /\belection results?\b/i, /\bcandidate for\b/i, /\bvacan(t|cy) (seat|position)s? (is|are) open\b/i];
    for (const file of committeeFiles) {
      const raw = readFileSync(path.join(committeeDir, file), 'utf8');
      for (const pattern of banned) expect(raw, `${file} matches ${pattern}`).not.toMatch(pattern);
    }
  });
});

describe('citations', () => {
  it('rejects pages outside the verified section map', () => {
    expect(citationProblem({ source: 'general-laws-2025', section: '35.5', pages: '59' })).toBeNull();
    expect(citationProblem({ source: 'general-laws-2025', section: '35.5', pages: '60' })).toMatch(/printed pages 59/);
    expect(citationProblem({ source: 'general-laws-2025', section: '99.9', pages: '10' })).toMatch(/not in the verified page map/);
    expect(citationProblem({ source: 'general-laws-2025', pages: '59' })).toMatch(/needs a section/);
    expect(citationProblem({ source: 'handbook-2023', pages: '40' })).toMatch(/25–39/);
    expect(citationProblem({ source: 'handbook-2023', section: '35.5', pages: '27' })).toMatch(/pages, not sections/);
    expect(citationProblem({ source: 'handbook-2023', pages: '28-29' })).toMatch(/en-dash/);
  });

  it('formats citations and links to the matching PDF page', () => {
    expect(formatCitation({ source: 'general-laws-2025', section: '35.7', pages: '60' })).toBe('General Laws §35.7, p. 60');
    expect(formatCitation({ source: 'handbook-2023', pages: '29–30' })).toBe('Handbook pp. 29–30');
    expect(citationHref({ source: 'general-laws-2025', section: '35.7', pages: '60' })).toMatch(/General-Laws\.pdf#page=65$/);
    expect(citationHref({ source: 'handbook-2023', pages: '29–30' })).toMatch(/Handbook\.pdf#page=29$/);
  });

  it('rejects a statement that combines General Laws and handbook citations under one label', () => {
    const data = matter(readFileSync(path.join(committeeDir, 'loss-prevention.md'), 'utf8')).data;
    data.qualifications.members = [
      {
        text: 'Trustees serve by virtue of office, and members should know the CAP Reference Manual.',
        basis: 'handbook',
        cite: [
          { source: 'general-laws-2025', section: '40.3', pages: '70' },
          { source: 'handbook-2023', pages: '37' },
        ],
      },
    ];
    expect(committeeSchema.safeParse(data).success).toBe(false);
  });

  it('keeps every statement to the single source its label names', () => {
    for (const item of committees) {
      const data = item.data;
      const statements = [
        data.chairSelection,
        data.composition.summary,
        ...data.qualifications.chair,
        ...data.qualifications.members,
        ...data.responsibilities,
        ...data.activities,
        ...data.requirements,
        ...data.reporting,
      ];
      for (const statement of statements) {
        if (statement.basis === 'editorial') continue;
        const expected = statement.basis === 'general-laws' ? 'general-laws-2025' : 'handbook-2023';
        expect(statement.cite.every((cite) => cite.source === expected), `${item.id}: ${statement.text}`).toBe(true);
      }
    }
  });

  it('separates the Loss Prevention Trustee rule from the CAP manual guidance', () => {
    const members = committee('loss-prevention').qualifications.members;
    const trustees = members.find((statement) => statement.text.includes('Trustees serve'));
    const cap = members.find((statement) => statement.text.includes('CAP'));
    expect(trustees?.basis).toBe('general-laws');
    expect(trustees?.cite).toEqual([{ source: 'general-laws-2025', section: '40.3', pages: '70' }]);
    expect(cap?.basis).toBe('handbook');
    expect(cap?.cite).toEqual([{ source: 'handbook-2023', pages: '37' }]);
  });

  it('rejects a handbook statement presented as a General Laws requirement', () => {
    const data = matter(readFileSync(path.join(committeeDir, 'membership.md'), 'utf8')).data;
    data.requirements = [{ text: 'The handbook suggests greeting members.', basis: 'handbook', cite: [{ source: 'handbook-2023', pages: '27' }] }];
    expect(committeeSchema.safeParse(data).success).toBe(false);
  });
});

describe('organization relationships', () => {
  const model = buildOrganization(roles, relationships, committees);

  it('connects only roles and committees that exist', () => {
    expect(relationshipProblems(model.nodes.map((node) => node.id), relationships)).toEqual([]);
    expect(() => buildOrganization(roles, [...relationships, { ...relationships[0], id: 'broken', to: 'nobody' }], committees)).toThrow(/nobody/);
  });

  it('uses unique ids', () => {
    expect(new Set(roles.map((role) => role.id)).size).toBe(roles.length);
    expect(new Set(relationships.map((relation) => relation.id)).size).toBe(relationships.length);
  });

  it('places the elected officers and the Junior Past President on the Board', () => {
    const onBoard = relationships.filter((relation) => relation.to === 'board-of-officers' && relation.type === 'serves-on').map((relation) => relation.from);
    expect(onBoard.sort()).toEqual(['administrator', 'chaplain', 'junior-past-president', 'president', 'treasurer', 'trustees', 'vice-president']);
    expect(roles.filter((role) => role.boardMember).map((role) => role.id).sort()).toEqual(onBoard.sort());
  });

  it('keeps appointed officers off the Board', () => {
    for (const id of ['sergeant-at-arms', 'inner-guard', 'outer-guard']) {
      expect(relationships.some((relation) => relation.from === id && relation.to === 'board-of-officers')).toBe(false);
      expect(relationships.some((relation) => relation.from === 'president' && relation.to === id && relation.type === 'appoints')).toBe(true);
    }
  });

  it('supports both Trustee structures', () => {
    const trustees = roles.find((role) => role.id === 'trustees')!;
    expect(trustees.termVariants.map((variant) => variant.model).sort()).toEqual([...trusteeModels].sort());
    for (const trustee of trusteeModels) {
      expect(relationships.some((relation) => relation.model === trustee && relation.to === 'loss-prevention')).toBe(true);
    }
  });

  it('shows every relationship on the chart as a line, a panel, or a note', () => {
    const drawn = new Set([
      ...chartConnectors.flatMap((connector) => connector.relationships),
      ...committeePanelRelationships,
      ...boardMembershipRelationships(relationships),
    ]);
    const chipped = new Set([...chartChips(model).values()].flat().map((chip) => chip.relationshipId));
    for (const relation of relationships) {
      expect(drawn.has(relation.id) || chipped.has(relation.id), relation.id).toBe(true);
    }
    for (const id of drawn) expect(relationships.some((relation) => relation.id === id), id).toBe(true);
  });

  it('keeps the Fellowship Committee exception to the President’s report authority', () => {
    const reports = relationships.find((relation) => relation.id === 'president-requires-committee-reports')!;
    expect(reports.label).toContain('except the Fellowship Committee');
    expect(standingCommitteeIds as readonly string[]).not.toContain('fellowship');
    for (const file of ['committees.md', 'organization.md']) {
      const body = matter(readFileSync(path.join(root, 'src', 'content', 'articles', file), 'utf8')).content;
      expect(body, file).toContain('except the Fellowship Committee');
      expect(body, file).toContain('The Fellowship Committee is not one of the eleven standing committees');
    }
  });

  it('lists no local groups until their authorization is documented', () => {
    expect(relationships.some((relation) => relation.from === 'local-groups' || relation.to === 'local-groups')).toBe(false);
    expect(roles.find((role) => role.id === 'local-groups')?.summary).toContain('None are listed');
  });
});
