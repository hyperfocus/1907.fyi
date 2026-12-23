import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const articlePath = 'src/content/articles/new-member-orientation.md';

function read(relative: string) {
  return readFileSync(path.join(root, relative), 'utf8');
}

describe('new member orientation article', () => {
  it('is improved in place, with one title and one source file', () => {
    const titled = readdirSync(path.join(root, 'src/content/articles')).filter((file) =>
      read(path.join('src/content/articles', file)).includes('title: New Member Orientation'),
    );
    expect(titled).toEqual(['new-member-orientation.md']);
  });

  it('keeps the approved opening and the verified source references', () => {
    const article = read(articlePath);
    expect(article).toContain('Welcome to Lacey Moose Lodge #1907.');
    expect(article).toContain('You don’t have to learn everything at once.');
    expect(article).toContain('https://www.mooseintl.org/wp-content/uploads/2023/04/Moose-Orientation-Guide-2022.pdf');
    expect(article).toContain('PDF pages 2, 7, 9, and 11.');
    expect(article).toContain('§28.6, printed page 48');
    expect(article).toContain('Source:** Moose New Member Orientation Program, May 2022, PDF page 7, question 3.');
    expect(article).toContain('Mooseheart Child City and School');
    expect(article).toContain('Moosehaven');
  });

  it('links to existing guides and keeps the account boundary explicit', () => {
    const article = read(articlePath);
    for (const href of [
      '/meetings/',
      '/learn/membership-rights-and-responsibilities/',
      '/calendar/',
      '/volunteer/',
      '/get-involved/committees/',
      '/learn/officer-responsibilities/',
      '/meetings/general-membership-meetings/',
      '/meetings/motions-and-voting/',
      '/meetings/written-new-business/',
      '/account/',
    ]) {
      expect(article.includes(`(${href})`) || article.includes(`href="${href}"`), href).toBe(true);
    }
    expect(article).toContain('does not verify your membership status');
  });

  it('does not claim a Lacey orientation class, a requirement, or local details it cannot source', () => {
    const article = read(articlePath).toLowerCase();
    expect(article).not.toContain('lacey lodge holds orientation');
    expect(article).not.toContain('lacey lodge currently holds');
    expect(article).not.toMatch(/lacey (?:moose )?lodge(?: #1907)? (?:currently )?(?:holds|schedules|offers) (?:an |a separate )?orientation/);
    expect(article).toContain('explore the official [moose new member orientation program](https://www.mooseintl.org/new-member-orientation-program/).');
    expect(article).toContain('these are suggestions, not membership requirements.');
    expect(article).not.toMatch(/\bcompleting this (website )?guide (satisfies|fulfills)\b/);
  });
});
