import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { articleSchema, committeeSchema } from '../src/lib/schemas';
import { learningTopics } from '../src/lib/site';
import { templateSectionId } from '../src/lib/toolkit/anchors';
import { rtfEscape, templateToRtf, templateToText } from '../src/lib/toolkit/render';
import {
  committeeTemplates,
  recordsNotice,
  templateFileHref,
  templateHref,
  templateNotice,
  templateSaveId,
  toolkitHrefs,
} from '../src/lib/toolkit/templates';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

/** Heading ids as Astro builds them (github-slugger): lowercase, punctuation dropped, spaces to hyphens. */
function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');
}

function headingIds(markdown: string): string[] {
  return [...markdown.matchAll(/^#{2,3} (.+)$/gm)].map((match) => headingSlug(match[1].trim()));
}

const guide = read('src/content/articles/committee-startup-guide.md');
const authority = read('src/content/articles/committee-authority.md');
const library = read('src/content/articles/committee-templates.md');
const committeeFiles = readdirSync(path.join(root, 'src/content/committees')).filter((name) => name.endsWith('.md'));

describe('committee template library', () => {
  it('has exactly the eleven approved templates, in order', () => {
    expect(committeeTemplates.map((template) => template.title)).toEqual([
      'Committee charter',
      'Startup checklist',
      'Initial meeting agenda',
      'Recurring meeting agenda',
      'Meeting notes',
      'Annual operating plan',
      'Project proposal',
      'Action item register',
      'Monthly committee report',
      'Written New Business',
      'Leadership handoff',
    ]);
    const slugs = committeeTemplates.map((template) => template.slug);
    expect(new Set(slugs).size).toBe(11);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it('gives every template a purpose, a use, sections and unique heading ids', () => {
    for (const template of committeeTemplates) {
      expect(template.purpose.length).toBeGreaterThan(20);
      expect(template.useWhen.length).toBeGreaterThan(10);
      expect(template.sections.length).toBeGreaterThan(1);
      const ids = template.sections.map((section) => templateSectionId(template.slug, section.heading));
      expect(new Set(ids).size).toBe(ids.length);
      for (const section of template.sections) {
        expect(section.blocks.length).toBeGreaterThan(0);
        for (const block of section.blocks) {
          if (block.kind === 'table') expect(block.rows).toBeGreaterThan(0);
        }
      }
    }
  });

  it('marks the templates that could attract confidential material', () => {
    const withNotice = committeeTemplates.filter((template) => template.records).map((template) => template.slug);
    expect(withNotice).toEqual(['meeting-notes', 'monthly-committee-report', 'leadership-handoff']);
    expect(recordsNotice).toContain('Application Review');
    expect(recordsNotice).toContain('Financial Review');
    expect(recordsNotice).toContain('executive session');
    expect(recordsNotice).toContain('not official minutes');
  });

  it('never asks for confidential details', () => {
    const labels = committeeTemplates.flatMap((template) =>
      template.sections.flatMap((section) =>
        section.blocks.flatMap((block) => (block.kind === 'fields' ? block.fields.map((field) => field.label) : [])),
      ),
    );
    for (const label of labels) {
      expect(label).not.toMatch(/applicant|address|phone|email|social security|finding|ballot|candidate/i);
    }
  });

  it('labels every template as a recommendation, not an official form', () => {
    expect(templateNotice).toContain('Recommended template');
    expect(templateNotice).toContain('not a Moose International form');
  });

  it('links guidance only to published internal pages and real headings', () => {
    const anchors = new Map<string, string[]>([[toolkitHrefs.guide, [...headingIds(guide), 'start-here', 'how-to-read-this-guide']]]);
    expect(read('src/components/toolkit/StartupGuideIntro.astro')).toContain('id="start-here"');
    expect(read('src/components/SourceKey.astro')).toContain("headingId = 'how-to-read-this-guide'");
    for (const template of committeeTemplates) {
      for (const link of template.guidance) {
        expect(link.href.startsWith('/')).toBe(true);
        const [page, hash] = link.href.split('#');
        if (hash) expect(anchors.get(page), `${template.slug}: ${link.href}`).toContain(hash);
      }
    }
  });

  it('links every template back to the Committee Startup Guide', () => {
    for (const template of committeeTemplates) {
      expect(
        template.guidance.some((link) => link.href.startsWith(toolkitHrefs.guide)),
        template.slug,
      ).toBe(true);
    }
  });

  it('says that completing the Written New Business template submits nothing', () => {
    const template = committeeTemplates.find((item) => item.slug === 'written-new-business')!;
    const text = templateToText(template);
    expect(text).toContain('Completing or downloading this template does not submit anything to the lodge.');
    expect(text).toContain('it does not lead straight to debate or a vote');
    expect(text).not.toMatch(/ask the lodge/i);
  });

  it('presents the Annual Operating Plan as the initial operating plan template too', () => {
    const plan = committeeTemplates.find((item) => item.slug === 'annual-operating-plan')!;
    expect(plan.useWhen).toContain('initial operating plan');
    expect(plan.guidance.map((link) => link.href)).toContain(`${toolkitHrefs.guide}#7-write-an-initial-operating-plan`);
    expect(committeeTemplates.filter((item) => /initial.*plan/i.test(item.title))).toEqual([]);
  });

  it('builds stable page, download and saved-item addresses', () => {
    expect(templateHref('meeting-notes')).toBe('/learn/committee-templates/meeting-notes/');
    expect(templateFileHref('meeting-notes', 'rtf')).toBe('/learn/committee-templates/files/meeting-notes.rtf');
    expect(templateFileHref('meeting-notes', 'txt')).toBe('/learn/committee-templates/files/meeting-notes.txt');
    expect(templateSaveId('meeting-notes')).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/);
  });
});

describe('template downloads', () => {
  it('escapes RTF control characters and non-ASCII text', () => {
    expect(rtfEscape('a{b}c\\d')).toBe('a\\{b\\}c\\\\d');
    expect(rtfEscape('lodge’s')).toBe('lodge\\u8217?s');
    expect(rtfEscape('\u2610')).toBe('\\u9744?');
    expect(rtfEscape('\uFFFD')).toBe('\\u-3?');
    expect(rtfEscape('😀')).toBe('\\u-10179?\\u-8704?');
  });

  for (const template of committeeTemplates) {
    it(`renders ${template.slug} as balanced, ASCII-only RTF`, () => {
      const rtf = templateToRtf(template);
      expect(rtf.startsWith('{\\rtf1\\ansi')).toBe(true);
      expect(rtf.endsWith('}')).toBe(true);
      expect([...rtf].every((char) => char === '\t' || char === '\n' || char === '\r' || (char >= ' ' && char <= '~'))).toBe(true);
      const unescaped = rtf.replace(/\\[\\{}]/g, '');
      let depth = 0;
      for (const char of unescaped) {
        if (char === '{') depth += 1;
        if (char === '}') depth -= 1;
        expect(depth).toBeGreaterThanOrEqual(0);
      }
      expect(depth).toBe(0);
      const tables = template.sections.flatMap((section) => section.blocks.filter((block) => block.kind === 'table'));
      const expectedRows = tables.reduce((sum, table) => sum + table.rows + 1, 0);
      expect(rtf.match(/\\trowd/g)?.length ?? 0).toBe(expectedRows);
      expect(rtf).toContain(rtfEscape(template.title));
      expect(rtf).toContain(rtfEscape(templateNotice));
      expect(rtf.includes(rtfEscape(recordsNotice))).toBe(template.records);
    });

    it(`renders ${template.slug} as plain text with every field and notice`, () => {
      const text = templateToText(template);
      expect(text).toContain('\r\n');
      expect(text).not.toMatch(/(?<!\r)\n/);
      expect(text.startsWith(template.title.toUpperCase())).toBe(true);
      expect(text).toContain(templateNotice);
      expect(text.includes(recordsNotice)).toBe(template.records);
      expect(text).toContain(`https://1907.fyi${templateHref(template.slug)}`);
      for (const section of template.sections) {
        expect(text).toContain(section.heading.toUpperCase());
        for (const block of section.blocks) {
          if (block.kind === 'fields') for (const field of block.fields) expect(text).toContain(`${field.label}: `);
          if (block.kind === 'checklist') for (const item of block.items) expect(text).toContain(`[ ] ${item}`);
        }
      }
      expect(text).toContain('Not an official form of Lacey Moose Lodge #1907 or Moose International.');
      expect(text).not.toContain('Template:');
    });
  }
});

describe('committee startup guidance', () => {
  it('publishes the guide, the authority guide and the library as verified Learning Center articles', () => {
    for (const [name, source] of [
      ['committee-startup-guide', guide],
      ['committee-authority', authority],
      ['committee-templates', library],
    ] as const) {
      const { data } = matter(source);
      const parsed = articleSchema.safeParse(data);
      expect(parsed.success, name).toBe(true);
      expect(data.section).toBe('learning');
      expect(data.draft).toBe(false);
      expect(['2026-12-20', '2026-12-21'], name).toContain(data.verifiedDate);
      expect(learningTopics.some((topic) => topic.slug === name)).toBe(true);
      expect(source).not.toContain('Template:');
    }
  });

  it('covers the ten steps in order', () => {
    const steps = [...guide.matchAll(/^## (\d+)\. /gm)].map((match) => Number(match[1]));
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('cites the verified sections and pages', () => {
    for (const citation of [
      '§35.1, p. 58',
      '§35.5, p. 59',
      '§35.7, p. 60',
      '§40.3, p. 70',
      '§42.3, pp. 72–73',
      '§42.8, p. 74',
      '§43.3, p. 75',
      '§43.4, pp. 75–76',
      '§46.16, p. 85',
      '§46.17, p. 85',
    ]) {
      expect(guide).toContain(citation);
    }
    expect(guide).toContain('(p. 25)');
    expect(guide).toContain('(p. 26)');
    expect(guide).toContain('(p. 41)');
    expect(guide).toContain('February 2023, p. 64');
  });

  it('labels each paragraph by where it comes from', () => {
    const labeled = matter(guide)
      .content.split(/(?:\r?\n){2,}/)
      .filter((paragraph) =>
        /^\*\*(General Laws|Official guidance \((Handbook|Administrator’s Manual)\)|Suggested practice|Proposed initiative)\.\*\*/.test(paragraph),
      );
    expect(labeled.length).toBeGreaterThanOrEqual(25);
    for (const source of [guide, authority]) {
      expect(source).not.toMatch(/^\*\*(Handbook|Administrator’s Manual|Suggestion)\.\*\*/m);
    }
  });

  it('every paragraph label is one the source key explains and the source-tag plugin styles', async () => {
    const { sourceTagLabels } = await import('../src/lib/source-tags');
    const key = read('src/components/SourceKey.astro');
    for (const source of [guide, authority]) {
      const labels = new Set([...source.matchAll(/^\*\*([^*\n]+\.)\*\*/gm)].map((match) => match[1]));
      for (const label of labels) {
        if (label.startsWith('Chairing before')) continue;
        expect(sourceTagLabels as readonly string[], label).toContain(label);
      }
      expect(matter(source).data.sourceKey).toBe(true);
    }
    for (const label of ['General Laws.', 'Official guidance (Handbook).', 'Official guidance (Administrator’s Manual).', 'Suggested practice.']) {
      expect(key).toContain(label);
    }
    expect(key).toContain('The General Laws of The Moose');
    expect(key).toContain('Officers’ &amp; Committeemen’s Handbook');
    expect(key).toContain('Official Administrator’s Manual for Moose Lodges');
  });

  it('gives each of the ten steps a navigation entry, a heading and its templates', async () => {
    const { startupSteps } = await import('../src/lib/toolkit/guide');
    expect(startupSteps.map((step) => step.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const ids = headingIds(guide);
    const body = matter(guide).content;
    for (const step of startupSteps) {
      expect(ids, step.slug).toContain(step.slug);
      const start = body.indexOf(`## ${step.number}. `);
      const end = step.number < 10 ? body.indexOf(`## ${step.number + 1}. `) : body.indexOf('\n## ', start + 4);
      const section = body.slice(start, end);
      expect(section, step.slug).toContain('<p class="step-action"><strong>Suggested next step:</strong>');
      for (const slug of step.templates) expect(section, `${step.slug} → ${slug}`).toContain(templateHref(slug));
    }
    const covered = new Set(startupSteps.flatMap((step) => step.templates));
    expect(committeeTemplates.every((template) => covered.has(template.slug))).toBe(true);
  });

  it('links step 7 to the Annual Operating Plan as the initial plan template', () => {
    const body = matter(guide).content;
    const step7 = body.slice(body.indexOf('## 7. '), body.indexOf('## 8. '));
    expect(step7).toContain(templateHref('annual-operating-plan'));
    expect(step7).toContain('there is no separate initial-plan template');
  });

  it('presents the Kitchen Committee as a proposed initiative, not one of the eleven', () => {
    const body = matter(guide).content;
    const kitchen = body.slice(body.indexOf('### A proposed Kitchen Committee'), body.indexOf('## Where the sources differ'));
    expect(kitchen).toContain(
      '**Proposed initiative.** The proposed Kitchen Committee aims to support kitchen operations, coordinate volunteers and develop a sustainable schedule for food service at Lacey Moose Lodge #1907.',
    );
    expect(kitchen).toContain('It is a local proposal, not one of the eleven standing committees in the General Laws (§35.5, p. 59).');
    for (const part of [
      'Its proposed responsibilities are:',
      'coordinating kitchen volunteers and building consistent staffing',
      'planning food service and supporting special events',
      'developing kitchen operating procedures',
      'maintaining appropriate cleanliness and food safety',
      'identifying equipment and supply needs',
      'reducing unnecessary food waste',
      'coordinating with the President and the Board of Officers',
      'These are proposed responsibilities, not delegated authority.',
      'The path from proposal to committee',
    ]) {
      expect(kitchen, part).toContain(part);
    }
    expect(read('src/content/articles/committees.md')).toContain('A proposal becomes a committee only when the lodge establishes it.');
  });

  it('describes the kitchen without implying it is closed or that food preparation is prohibited', () => {
    const body = matter(guide).content;
    const kitchen = body.slice(body.indexOf('### A proposed Kitchen Committee'), body.indexOf('### Other local initiatives'));
    expect(kitchen).toContain('though food is still prepared for special events');
    expect(kitchen).toContain('regular food service the lodge can sustain');
    for (const source of [kitchen, read('src/components/ResourceDocumentGuide.astro')]) {
      expect(source).not.toMatch(/kitchen (?:is|has been) closed|kitchen is unavailable|food (?:preparation|service) is (?:prohibited|not allowed)/i);
      expect(source).not.toMatch(/the lodge’s kitchen policies|kitchen operating policy (?:is|requires)/i);
    }
  });

  it('presents technology support and community volunteer coordination as initiatives, and website tools as tools', () => {
    const body = matter(guide).content;
    const other = body.slice(body.indexOf('### Other local initiatives'), body.indexOf('## Where the sources differ'));
    expect(other).toMatch(/^\*\*Proposed initiative\.\*\* Two other local initiatives/m);
    expect(other).toContain('**Technology support:**');
    expect(other).toContain('**Community volunteer coordination:**');
    expect(other).toContain('These are website tools. Using them does not appoint anyone or give an initiative lodge authority.');
    for (const href of ['/volunteer/', '/account/skills/']) expect(other).toContain(`](${href})`);
    expect(other).not.toMatch(/hypothetical|might propose|for example, a member/i);
  });

  const approvalClaims =
    /\b(?:the|our|lacey(?:’s)?)\s+kitchen committee\s+(?:is|was|has been)\s+(?:approved|authorized|established|formed|created|recognized)|kitchen committee (?:chair|chairman|chairperson|coordinator)\s*(?:is\b|:)|(?:chair|lead)s? the kitchen committee\b|has been appointed|(?:join|sign up for|members of) the kitchen committee|kitchen committee (?:meets|oversees|manages|runs|operates)|kitchen (?:hours|shifts) (?:are|run)/i;

  it('never presents a proposed local committee as approved, staffed or in charge', () => {
    const kitchenText = (source: string) =>
      source.split(/\r?\n/).filter((line) => /kitchen/i.test(line)).join('\n');
    for (const file of [
      'src/content/articles/committee-startup-guide.md',
      'src/content/articles/committees.md',
      'src/content/articles/organization.md',
      'src/content/articles/how-we-label-information.md',
      'src/content/organization/roles.yaml',
      'src/components/ResourceDocumentGuide.astro',
      'src/components/SourceKey.astro',
      'src/lib/toolkit/templates.ts',
    ]) {
      expect(kitchenText(read(file)), file).not.toMatch(approvalClaims);
    }
    expect(guide).not.toMatch(/Lacey(?:’s)? (?:kitchen|technology|community volunteer) committee/i);
    expect(guide).not.toMatch(/(?:technology|community volunteer) committee (?:aims|objectives|is approved|has been)/i);
  });

  it('catches an approval claim in the safeguard pattern', () => {
    for (const claim of [
      'The Kitchen Committee is approved.',
      'The Kitchen Committee has been established by the Board.',
      'Kitchen Committee chair: a member',
      'Sign up for the Kitchen Committee today.',
      'The Kitchen Committee oversees food service.',
    ]) {
      expect(claim, claim).toMatch(approvalClaims);
    }
    expect('The proposed Kitchen Committee aims to support kitchen operations.').not.toMatch(approvalClaims);
  });

  it('says how a proposal becomes a committee and who decides', () => {
    const body = matter(guide).content;
    const section = body.slice(body.indexOf('## Proposed local committees and initiatives'), body.indexOf('### A proposed Kitchen Committee'));
    expect(section).toContain('A proposal becomes a lodge committee only when the lodge establishes it.');
    expect(section).toContain('is for the President, the Board of Officers and the membership to decide');
    const key = read('src/components/SourceKey.astro');
    expect(key).toContain('Proposed initiative.');
    expect(key).toContain('It becomes a lodge committee only');
  });

  it('publishes no internal research backlog wording on member-facing pages', () => {
    const backlog =
      /this site has not (?:yet )?(?:verified|confirmed)|has not been confirmed from an official|awaiting (?:local )?confirmation|pending verification|illustrations? only|hypothetical example|local status has not been established|information is unavailable|until an editor has|we do not know|scott (?:says|reports|said)|according to scott|bylaws will be linked|(?:ask|from) the administrator[^.\n]*bylaws|verified dates when they are confirmed/i;
    const files = [
      ...readdirSync(path.join(root, 'src/content/articles')).map((name) => `src/content/articles/${name}`),
      ...readdirSync(path.join(root, 'src/content/resources')).map((name) => `src/content/resources/${name}`),
      ...readdirSync(path.join(root, 'src/content/committees')).map((name) => `src/content/committees/${name}`),
      ...readdirSync(path.join(root, 'src/content/announcements')).map((name) => `src/content/announcements/${name}`),
    ].filter((file) => file.endsWith('.md') && matter(read(file)).data.draft === false);
    expect(files.length).toBeGreaterThan(30);
    for (const file of [
      ...files,
      'src/components/ResourceDocumentGuide.astro',
      'src/components/CalendarBoard.astro',
      'src/components/TopicList.astro',
      'src/pages/index.astro',
      'src/pages/get-involved/index.astro',
      'src/pages/resources/index.astro',
      'src/lib/site.ts',
      'src/lib/content.ts',
    ]) {
      expect(read(file), file).not.toMatch(backlog);
    }
  });

  it('does not claim to know which local committees Lodge #1907 has', () => {
    for (const source of [guide, authority, library, read('docs/ORGANIZATION.md')]) {
      expect(source).not.toMatch(/has not established|does not list any local committee|has no local committees/i);
    }
  });

  it('records where the sources differ instead of choosing silently', () => {
    expect(guide).toContain('## Where the sources differ');
    expect(guide).toContain('but do not set one for standing committees in the cited sections');
  });

  it('limits the interim chair role to committees the President is eligible for', () => {
    const interim = guide.slice(guide.indexOf('February 2023, p. 64'), guide.indexOf('**Suggested practice.** Start with the committee’s'));
    expect(interim).toContain('applies only where the President is eligible to serve');
    expect(interim).toMatch(/may not serve on the Financial Review Committee[^\n]*§35\.7, p\. 60/);
    expect(interim).toMatch(/Moose Legion Committee must be active Moose Legionnaires/);
    const differ = guide.slice(guide.indexOf('**Chairing before an appointment.**'));
    expect(differ).toContain('The General Laws do not mention an interim chair. They do restrict who may serve');
    expect(differ).not.toContain('The cited General Laws sections do not say this.');
  });

  it('states the §43.4 approval procedures instead of a single regular-meeting route', () => {
    expect(guide).toContain('Contracts and leases need membership approval and a Chief Compliance Officer dispensation.');
    expect(guide).toContain('Purchases of personal property or equipment under $10,000 need membership approval.');
    expect(guide).toContain('A cash payment is allowed only when a reimbursement check is written immediately');
    expect(guide).toContain('Refinancing an existing approved loan at a lower rate or shorter term, with no funds to the lodge, needs no dispensation');
    expect(guide).toContain('§43.4 does not say how a purchase of exactly $10,000 is treated.');
    expect(guide).not.toMatch(/Every contract, lease and purchase|A contract, lease or purchase needs membership approval/);
    expect(guide).toMatch(/need approval at a special meeting and a dispensation \(§43\.4, pp\. 75–76\)/);
    expect(guide).toContain('An approved plan or budget does not replace the approvals §43.4 requires.');
    expect(guide).not.toContain('Bring anything new or outside the plan back for approval.');
  });

  it('keeps election committees out under the editorial policy', () => {
    expect(guide).toContain('does not cover the Nominating or Election Committees');
  });
});

describe('committee authority guide', () => {
  it('covers the six kinds of decisions', () => {
    expect([...authority.matchAll(/^## (\d)\. (.+)$/gm)].map((match) => match[2])).toEqual([
      'Routine planning',
      'Work within responsibilities already authorized',
      'Recommendations for the Board of Officers',
      'Matters for the membership',
      'Money and other obligations',
      'Activities that need Moose International',
    ]);
  });

  it('does not reduce committees to New Business, approval to money, or every step to a motion', () => {
    expect(authority).toContain('Bringing ideas forward as written New Business is one part of that, not the whole job.');
    expect(authority).toContain('Approval is not only about money.');
    expect(authority).toContain('Work inside an approved plan does not need a separate motion for every step.');
    expect(authority).toContain('New or changed work needs whatever authorization applies to it');
    expect(authority).not.toMatch(/New or changed work does\./);
  });

  it('sets out the §43.4 transactions, meeting types and dispensations, with the §43.3 exception', () => {
    const money = authority.slice(authority.indexOf('## 5. Money'), authority.indexOf('## 6. '));
    expect(money).toContain('| Entering into any contract or lease | Yes | Yes |');
    expect(money).toContain('| Buying personal property or equipment over $10,000 | Yes, at a special meeting | Yes |');
    expect(money).toContain('| Buying personal property or equipment for less than $10,000 | Yes | No |');
    expect(money).toContain('| Any real estate transaction (governed by §46.6) | Yes, at a special meeting | Yes |');
    expect(money).toContain('Withdrawals from an authorized committee savings account need lodge approval but no Chief Compliance Officer dispensation (§43.3, p. 75).');
    expect(money).toContain('refinanced at a lower rate or shorter term');
    expect(money).toContain('does not say how a purchase of exactly $10,000 is treated');
    expect(money).toContain('The table compares what §43.4 requires for each transaction it lists');
    expect(money).not.toMatch(/These transactions need membership approval \*\*and\*\* a dispensation/);
    expect(money).toContain('| Borrowing money, including using a credit card | Yes, at a special meeting | Yes, except a qualifying refinancing (below) |');
    expect(money).toContain('| Withdrawing or reducing savings | Yes, at a special meeting | Yes, except committee savings under §43.3 (below) |');
    expect(money).toContain('A cash payment is allowed only when a reimbursement check is written immediately and included in the next deposit');
    const moose = authority.slice(authority.indexOf('## 6. '), authority.indexOf('## Common misunderstandings'));
    expect(moose).toContain('subject to the exceptions listed there');
    expect(moose).toContain('apart from the immediate reimbursement-check exception');
    expect(moose).not.toMatch(/savings withdrawals, encumbrances|Any expenditure made other than by official check \(/);
    expect(money).toContain('An approved plan or budget does not replace the approvals §43.4 requires');
    expect(authority).toContain('§42.3, pp. 72–73');
    expect(authority).toContain('§43.4, pp. 75–76');
  });

  it('reads §46.12 as a political restriction, not a ban on lodge fundraising', () => {
    expect(authority).not.toMatch(/political purposes, fundraisers or rallies/);
    expect(authority).toContain('political purposes, including political fundraisers or rallies');
    expect(authority).toContain('Ordinary lodge fundraisers are not political fundraisers');
    const profile = read('src/content/committees/government-relations.md');
    expect(profile).not.toMatch(/political purposes, fundraisers or rallies/);
    expect(authority).not.toMatch(/candidates forum|polling place/i);
  });

  it('says website activity never establishes lodge authority', () => {
    expect(authority).toContain('never appoints anyone or approves anything');
  });

  it('keeps the activity-group rule attributed to activity groups', () => {
    expect(authority).toContain('The cited sections do not state that activity-group rule for standing committees.');
  });
});

describe('template approval routes', () => {
  const proposal = committeeTemplates.find((template) => template.slug === 'project-proposal')!;
  const approvals = proposal.sections.find((section) => section.heading === 'Approvals needed')!;

  it('lets a project proposal identify a regular or special meeting and a dispensation', () => {
    const items = approvals.blocks.flatMap((block) => (block.kind === 'checklist' ? block.items : []));
    expect(items).toEqual(
      expect.arrayContaining([
        'Membership approval at a regular meeting',
        'Membership approval at a special meeting',
        'Chief Compliance Officer dispensation',
        'A contract, lease or purchase',
      ]),
    );
    const note = approvals.blocks.find((block) => block.kind === 'note');
    const noteText = note && note.kind === 'note' ? note.text : '';
    expect(noteText).toMatch(/^General Laws §43\.4: contracts and leases need membership approval and a Chief Compliance Officer dispensation\. /);
    expect(noteText).toContain('Purchases of personal property or equipment under $10,000 need membership approval.');
    expect(noteText).toContain('needs no dispensation (§43.4)');
    expect(noteText).toContain('need lodge approval but no dispensation (§43.3)');
    expect(noteText).toContain('§43.4 does not say how a purchase of exactly $10,000 is treated.');
    expect(noteText).not.toMatch(/every contract, lease and purchase/i);
    expect(noteText).toMatch(/An approved plan or budget does not replace these approvals\.$/);
    const fields = approvals.blocks.flatMap((block) => (block.kind === 'fields' ? block.fields.map((field) => field.label) : []));
    expect(fields).toContain('Approval procedure that applies');
  });

  it('keeps the approval routes the same in every format', () => {
    const text = templateToText(proposal);
    const rtf = templateToRtf(proposal);
    for (const phrase of ['Membership approval at a special meeting', 'Chief Compliance Officer dispensation', 'Approval procedure that applies']) {
      expect(text).toContain(phrase);
      expect(rtf).toContain(phrase);
    }
    expect(text).toContain('General Laws §43.4');
    expect(rtf).toContain('General Laws \\u167?43.4');
  });

  it('flags §43.4 in the charter and operating plan', () => {
    const plan = committeeTemplates.find((template) => template.slug === 'annual-operating-plan')!;
    expect(templateToText(plan)).toContain('An approved budget does not replace those approvals.');
    expect(templateToText(plan)).toContain('with the exceptions in §43.3 and §43.4');
    expect(templateToText(plan)).not.toContain('Contracts, leases and purchases need membership approval');
    expect(templateToText(plan)).toContain('Meeting type or dispensation');
    const charter = committeeTemplates.find((template) => template.slug === 'committee-charter')!;
    expect(templateToText(charter)).toContain('Note whether a regular or special meeting is required (General Laws §43.4).');
  });
});

describe('committee profiles feed the startup examples', () => {
  it('gives each of the eleven committees one to three editorial first steps', () => {
    expect(committeeFiles).toHaveLength(11);
    for (const file of committeeFiles) {
      const { data } = matter(read(`src/content/committees/${file}`));
      expect(data.startup?.length, file).toBeGreaterThanOrEqual(1);
      expect(data.startup.length, file).toBeLessThanOrEqual(3);
      expect(committeeSchema.shape.startup.safeParse(data.startup).success, file).toBe(true);
    }
  });

  it('caps the startup list at three', () => {
    expect(committeeSchema.shape.startup.safeParse(['One step long enough.', 'Two step long enough.', 'Three step long enough.', 'Four step long enough.']).success).toBe(false);
  });
});

describe('toolkit navigation', () => {
  it('links the toolkit from the directory, organization, chair and New Business articles', () => {
    expect(read('src/content/articles/committees.md')).toContain(toolkitHrefs.guide);
    expect(read('src/content/articles/organization.md')).toContain(toolkitHrefs.guide);
    expect(read('src/content/articles/committee-leadership.md')).toContain(toolkitHrefs.guide);
    expect(read('src/content/articles/written-new-business.md')).toContain('/learn/committee-templates/written-new-business/');
  });

  it('links every committee profile to its example, and the coordinator and admin areas to the toolkit', () => {
    expect(read('src/pages/get-involved/committees/[slug].astro')).toContain('`${toolkitHrefs.guide}#example-${committee.id}`');
    expect(read('src/pages/volunteer/dashboard.astro')).toContain('toolkitHrefs.templates');
    expect(read('src/pages/admin/organization/index.astro')).toContain('toolkitHrefs.templates');
  });

  it('keeps the chair article as an overview instead of a second copy', () => {
    const chair = read('src/content/articles/committee-leadership.md');
    expect(chair).not.toContain('What is the committee trying to accomplish?');
    expect(chair).not.toContain('- Decisions requested from the lodge.');
  });
});
