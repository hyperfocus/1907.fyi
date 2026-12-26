import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  articleDiagramBindings,
  committeeDecisionDiagram,
  diagrams,
  diagramsForArticle,
  financialOversightDiagram,
  intendedDiagramPages,
  lodgeGovernanceDiagram,
  membershipMeetingDiagram,
  oneMooseDiagram,
  volunteerParticipationDiagram,
  writtenNewBusinessDiagram,
} from '../src/lib/diagrams/registry';

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

describe('educational diagram registry', () => {
  it('keeps seven diagram definitions with sources and no election material', () => {
    expect(Object.keys(diagrams)).toHaveLength(8);
    for (const diagram of Object.values(diagrams)) {
      expect(diagram.sources.length, diagram.id).toBeGreaterThan(0);
      expect(JSON.stringify(diagram)).not.toMatch(/candidate|nomination|election schedule|election results/i);
    }
  });

  it('describes lodge governance without implying every Board seat is elected the same way', () => {
    expect(lodgeGovernanceDiagram.membership.description).toMatch(/Participates, votes and approves/);
    expect(lodgeGovernanceDiagram.board.items).toEqual([
      'President',
      'Vice President',
      'Administrator',
      'Treasurer',
      'Chaplain',
      'Junior Past President',
      'Three Trustees',
    ]);
    expect(lodgeGovernanceDiagram.board.note).toMatch(/Not every position is elected/);
    expect(lodgeGovernanceDiagram.committees.note).toMatch(/Presidential committee appointments/);
    expect(lodgeGovernanceDiagram.qualification).toMatch(/Committees report to the Board and the lodge/);
  });

  it('keeps Written New Business as referral first, with the Board-report clarification', () => {
    expect(writtenNewBusinessDiagram.steps).toHaveLength(5);
    expect(writtenNewBusinessDiagram.steps[1].description).toMatch(/referred to the Board/);
    expect(writtenNewBusinessDiagram.steps[4].highlight).toBe(true);
    expect(writtenNewBusinessDiagram.qualification).toMatch(/does not guarantee approval or a vote/);
    expect(writtenNewBusinessDiagram.steps.every((step) => !step.nextLabel)).toBe(true);
    expect(membershipMeetingDiagram.steps.every((step) => !step.nextLabel)).toBe(true);
    expect(read('src/content/articles/written-new-business.md')).toContain('The diagram above is the sequence.');
    expect(read('src/content/articles/written-new-business.md')).not.toContain('Prepare the proposal in writing.');
  });

  it('labels the membership-meeting timeline as a grouped summary and links New Business', () => {
    expect(membershipMeetingDiagram.steps).toHaveLength(7);
    expect(membershipMeetingDiagram.caption).toMatch(/grouped summary/);
    expect(membershipMeetingDiagram.caption).toMatch(/not the complete official order of business/);
    expect(membershipMeetingDiagram.steps[5].href).toBe('/meetings/written-new-business/');
  });

  it('routes committee decisions without letting an approved plan spend or bind the lodge', () => {
    expect(committeeDecisionDiagram.question).toBe('What does the committee want to do?');
    expect(committeeDecisionDiagram.branches.map((branch) => branch.id)).toEqual(['routine', 'authorized', 'new-activity']);
    expect(committeeDecisionDiagram.qualification).toMatch(/approved operating plan/);
  });

  it('keeps Treasurer and Trustee controls parallel and the Financial Review independent', () => {
    expect(financialOversightDiagram.treasurer.description).toMatch(/weekly/);
    expect(financialOversightDiagram.trustees.description).toMatch(/Examine bills/);
    expect(financialOversightDiagram.review.items).toEqual([
      'Three committee members.',
      'All three sign the report.',
      'Report completed within ten days of the close of the preceding month’s business.',
    ]);
    expect(financialOversightDiagram.qualification).toMatch(/Administrator’s financial report is distinct/);
  });

  it('treats One Moose paths as optional memberships, not lodge departments', () => {
    expect(oneMooseDiagram.qualification).toMatch(/do not provide extra votes/);
    expect(oneMooseDiagram.qualification).toMatch(/not organizational departments/);
    expect(oneMooseDiagram.chapter.description).toMatch(/Lacey Chapter #2230/);
    expect(oneMooseDiagram.legion.description).toMatch(/Legionnaires serve on the lodge committee/);
    expect(oneMooseDiagram.explanation.join(' ')).toContain('Eligible women may join');
    expect(oneMooseDiagram.explanation.join(' ')).toContain('Eligible men may join');
    expect(read('src/components/diagrams/OneMooseDiagram.astro')).toContain('FlowchartGraphic');
    expect(read('src/content/articles/understanding-one-moose.md')).not.toContain('<figure>');
    expect(read('src/content/articles/understanding-one-moose.md')).toContain('Eligible women may join the Chapter');
    expect(read('src/content/articles/understanding-one-moose.md')).toContain('Which membership do I need?');
  });

  it('keeps volunteer-hour reporting outside 1907.fyi', () => {
    expect(volunteerParticipationDiagram.siteSteps).toHaveLength(3);
    expect(volunteerParticipationDiagram.mooseSteps[0].step).toBe(4);
    expect(volunteerParticipationDiagram.qualification).toMatch(/does not record, submit or confirm/);
    expect(volunteerParticipationDiagram.qualification).toMatch(/without signing up/);
  });

  it('binds article diagrams to the intended slugs only', () => {
    expect(diagramsForArticle('written-new-business', 'lead')).toHaveLength(1);
    expect(diagramsForArticle('general-membership-meetings', 'after-schedule')).toHaveLength(1);
    expect(diagramsForArticle('meeting-agendas')).toHaveLength(0);
    expect(diagramsForArticle('officer-responsibilities')).toHaveLength(0);
    expect(articleDiagramBindings.every((binding) => intendedDiagramPages.some((page) => page.diagramId === binding.diagramId || page.path.includes(binding.slug)))).toBe(true);
  });

  it('renders diagrams from components rather than duplicated article markup', () => {
    const articlePage = read('src/components/ArticlePage.astro');
    expect(articlePage).toContain('diagramsForArticle');
    expect(articlePage).toContain('ArticleDiagram');
    expect(read('src/pages/volunteer/index.astro')).toContain('VolunteerParticipationDiagram');
    expect(read('src/components/organization/OrganizationChart.astro')).toContain('data-diagram="lodge-governance"');
    expect(read('src/components/organization/OrganizationExplorer.astro')).toContain('LodgeGovernanceOverview');
    expect(read('src/content/articles/meeting-agendas.md')).toContain('/meetings/general-membership-meetings/#membership-meeting-diagram');
  });
});
