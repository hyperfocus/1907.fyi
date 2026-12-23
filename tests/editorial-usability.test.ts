import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { articleSchema } from '../src/lib/schemas';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

describe('written New Business', () => {
  const source = read('src/content/articles/written-new-business.md');
  const { data, content } = matter(source);

  it('is a valid, published, verified article', () => {
    expect(articleSchema.safeParse(data).success).toBe(true);
    expect(data.draft).toBe(false);
    expect(data.verifiedDate).toBe('2026-12-21');
  });

  it('sets out the five stages in order', () => {
    const steps = [...content.matchAll(/^\d\. \*\*(.+?)\*\*/gm)].map((match) => match[1]);
    expect(steps).toEqual([
      'Prepare the proposal in writing.',
      'It is referred to the Board of Officers first.',
      'The Board considers it.',
      'The Board reports at the next regular lodge meeting.',
      'The membership considers it, when a decision is needed.',
    ]);
  });

  it('cites the verified sources', () => {
    for (const citation of ['§42.8, p. 74', '§42.2, p. 72', '(pp. 17–18)', '(p. 16)', 'February 2023, p. 11 of 92']) {
      expect(content).toContain(citation);
    }
  });

  it('separates the referral from later consideration', () => {
    expect(content).toContain('## Referral comes before debate');
    expect(content).toContain('It does not lead straight to debate or a vote.');
    expect(content).toContain('It does not guarantee approval, and it does not guarantee a vote on a particular date.');
  });

  it('gives one actionable next step for local delivery without inventing a method', () => {
    expect(content).not.toContain('Where do I send it?');
    expect(content).toContain('They do not set a form, address or deadline for handing in a written item.');
    expect(content).toContain('ask the President or the Administrator.');
    expect(content).not.toMatch(/awaiting confirmation|has not (?:yet )?confirmed|This page will be updated/i);
    expect(content).not.toMatch(/submission box|email it to|@1907|deadline is/i);
    expect(content.match(/ask the lodge/gi) ?? []).toHaveLength(0);
  });

  it('does not presume proposals must be delivered before a meeting', () => {
    expect(source).not.toMatch(/by when|before a meeting|before the meeting/i);
  });

  it('says the template submits nothing and offers every format', () => {
    expect(content).toContain('Filling in or downloading the template does not send anything to the lodge.');
    expect(content).toContain('(.rtf)');
    expect(content).toContain('(.txt)');
    expect(content).toContain('/learn/committee-templates/written-new-business/');
  });
});

describe('first general membership meeting', () => {
  const content = matter(read('src/content/articles/general-membership-meetings.md')).content;

  it('replaces the “properly before the membership” wording with two plain stages', () => {
    expect(content).not.toContain('properly before the membership');
    expect(content).toContain('**First, referral.**');
    expect(content).toContain('**Then, consideration.**');
    expect(content).toContain('It doesn’t lead straight to debate or a vote that evening');
  });

  it('keeps the motion sequence in the book-drive example', () => {
    const example = content.slice(content.indexOf('Suppose you want the lodge to hold a book drive'));
    const order = ['moves that the lodge hold the book drive', 'seconds the motion', 'states the motion', 'discuss it', 'puts it to a vote', 'announces the result'];
    const positions = order.map((phrase) => example.indexOf(phrase));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });
});

describe('Understanding Lodge Officers', () => {
  const source = read('src/content/articles/officer-responsibilities.md');

  it('explains each office with cited sections and does not name current officers', () => {
    for (const heading of ['President', 'Vice President', 'Administrator', 'Treasurer', 'Chaplain', 'Trustees', 'Junior Past President']) {
      expect(source).toMatch(new RegExp(`^## ${heading}\\r?$`, 'm'));
    }
    expect(source).toContain('This page describes the offices.');
    expect(source).toContain('[Meet Lacey\'s current lodge leadership](/learn/leadership-directory/)');
    for (const name of ['Warren Smith', 'Joe Pandorf', 'Bobby Brown', 'Kasper', 'Rich Smith', 'Dan Cortese', 'Anthony Naia', 'DiNicola', 'Nicole Nielsen']) {
      expect(source).not.toContain(name);
    }
    expect(source).not.toMatch(/This site has not confirmed/);
  });

  it('keeps the qualifications and exceptions the General Laws attach to each duty', () => {
    const text = source.replace(/\s+/g, ' ');
    expect(text).toContain('They may require reports from all committees except the Fellowship Committee, and from activity units and officers (§35.5, p. 59).');
    expect(text).toContain('counts all votes, but not ballots');
    expect(text).toContain('Subject to §36.1, the Treasurer performs the Administrator’s duties when the Administrator cannot because of sickness or another short-term disability (§38.1, p. 68).');
    expect(text).toContain('never for more than six months (§36.1, p. 63)');
    expect(text).toContain('Within 21 days of receiving the written request, the Administrator must let the active member view them, but not copy or remove them.');
    expect(text).toContain('(§36.10, pp. 66–67)');
    expect(text).toContain('so your dues and membership record are part of the records they maintain (§36.4, p. 65)');
    expect(text).not.toContain('are records the Administrator keeps');
    expect(text).not.toMatch(/help the President keep order and count votes|the Treasurer steps in|chairs are appointed by the President\./);
    expect(text).toContain('when the member is within a reasonable distance of the lodge and the lodge has not made other arrangements (§35.13, p. 62)');
  });
});

describe('Resource Center document guide', () => {
  const guide = read('src/components/ResourceDocumentGuide.astro');

  it('distinguishes bylaws, the certificate, Social Quarters rules, kitchen policies, the General Laws and manuals', () => {
    for (const id of ['general-laws', 'bylaws', 'certificate', 'social-quarters', 'kitchen', 'manuals']) {
      expect(guide).toContain(`data-document="${id}"`);
    }
    expect(guide).toContain('They do not describe it as holding the lodge’s Social Quarters rules');
    const text = guide.replace(/\s+/g, ' ');
    expect(text).toContain('<dt class={dt}>The bylaws certificate</dt>');
    expect(text).not.toMatch(/charter certificate/i);
    expect(text).toContain('Developing kitchen operating procedures is one aim of the');
    expect(text).toContain('/learn/committee-startup-guide/#a-proposed-kitchen-committee');
    expect(text).toContain('Rules and Regulations for Private Social Quarters Operation, revised August 2025, Rules 1–18');
    expect(text).toContain('https://www.mooseintl.org/wp-content/uploads/2025/08/2025-Social-Quarters-Rules-Regulations.pdf');
    expect(text).not.toMatch(/kitchen (?:is|has been) closed|food (?:preparation|service) is prohibited/i);
    expect(text).not.toMatch(/ask the Administrator for[^.]*bylaws|current cop(?:y|ies) of[^.]*bylaws/i);
    expect(text).not.toMatch(/This site has not confirmed|no kitchen polic(?:y|ies) (?:exist|apply)/i);
    expect(text).toContain('after giving the membership 30 days’ written notice');
    expect(text).toContain('No rule may conflict with the laws of The Moose or with local, state or national law.');
    expect(text).toContain('eight members or 2% of the active members, whichever is greater');
    expect(text).toContain('which is official guidance rather than law');
    expect(text).not.toContain('Any kitchen policy would be a local lodge document');
    for (const citation of ['§26.7, p. 43', '§48.1, p. 89', '§48.2, pp. 89–90', '§48.3, p. 90']) {
      expect(guide).toContain(citation);
    }
  });

  it('does not keep a placeholder asking for a local bylaws document', () => {
    expect(existsSync(path.join(root, 'src/content/resources/lodge-bylaws.md'))).toBe(false);
  });
});

describe('source tags', () => {
  it('tags only known labels that open a paragraph', async () => {
    const { tagSourceLabels } = await import('../src/lib/source-tags');
    expect(tagSourceLabels('<p><strong>General Laws.</strong> Text</p>')).toBe('<p><strong class="source-tag">General Laws.</strong> Text</p>');
    expect(tagSourceLabels('<p><strong>Official guidance (Administrator&#x2019;s Manual).</strong> x</p>')).toContain('class="source-tag"');
    expect(tagSourceLabels('<p>See <strong>General Laws.</strong></p>')).not.toContain('source-tag');
    expect(tagSourceLabels('<p><strong>For members:</strong> x</p>')).not.toContain('source-tag');
  });
});

describe('authority labels on articles', () => {
  const page = read('src/components/ArticlePage.astro');

  it('lists the labels compactly and explains them from authority.ts', () => {
    expect(page).not.toContain('Other labels on this page');
    expect(page).toContain('data-authority-labels');
    expect(page).toContain('authorityInfo[level].description');
    expect(page).toContain('data-print-open');
  });
});
