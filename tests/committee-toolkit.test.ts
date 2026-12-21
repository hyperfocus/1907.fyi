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
    const anchors = new Map<string, string[]>([[toolkitHrefs.guide, headingIds(guide)]]);
    for (const template of committeeTemplates) {
      for (const link of template.guidance) {
        expect(link.href.startsWith('/')).toBe(true);
        const [page, hash] = link.href.split('#');
        if (hash) expect(anchors.get(page), `${template.slug}: ${link.href}`).toContain(hash);
      }
    }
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
      expect(data.verifiedDate).toBe('2026-12-20');
      expect(learningTopics.some((topic) => topic.slug === name)).toBe(true);
      expect(source).not.toContain('Template:');
    }
  });

  it('covers the ten steps in order', () => {
    const steps = [...guide.matchAll(/^## (\d+)\. /gm)].map((match) => Number(match[1]));
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('cites the verified sections and pages', () => {
    for (const citation of ['§35.1, p. 58', '§35.5, p. 59', '§42.8, p. 74', '§43.3, p. 75', '§46.16, p. 85', '§46.17, p. 85']) {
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
      .filter((paragraph) => /^\*\*(General Laws|Handbook|Administrator’s Manual|Suggestion|Hypothetical examples)\.\*\*/.test(paragraph));
    expect(labeled.length).toBeGreaterThanOrEqual(25);
  });

  it('never presents a proposed local committee as approved', () => {
    expect(guide).toContain('These are illustrations only. Lodge #1907 has not established them, and this site does not list any local committee.');
    expect(guide).toContain('Until the lodge acts, it is a proposal, not a committee.');
    expect(guide).not.toMatch(/Lacey(?:’s)? (?:kitchen|technology|community volunteer) committee/i);
  });

  it('records where the sources differ instead of choosing silently', () => {
    expect(guide).toContain('## Where the sources differ');
    expect(guide).toContain('but do not set one for standing committees in the cited sections');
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
  });

  it('says website activity never establishes lodge authority', () => {
    expect(authority).toContain('never appoints anyone or approves anything');
  });

  it('keeps the activity-group rule attributed to activity groups', () => {
    expect(authority).toContain('The cited sections do not state the same rule for standing committees.');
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
