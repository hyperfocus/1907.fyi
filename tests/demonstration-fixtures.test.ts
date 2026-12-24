import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

function frontmatter(file: string) {
  const text = readFileSync(file, 'utf8');
  return text.split(/^---\r?$/m)[1] ?? '';
}

describe('demonstration fixtures', () => {
  const files = ['events', 'volunteers'].flatMap((collection) => {
    const directory = path.join(root, 'src/content', collection);
    return readdirSync(directory)
      .filter((name) => name.endsWith('.md'))
      .map((name) => path.join(directory, name));
  });
  const demonstrations = files.filter((file) => /^demonstration: true\r?$/m.test(frontmatter(file)));

  it('keeps development fixtures available', () => {
    expect(demonstrations.length).toBeGreaterThan(0);
  });

  it('keeps every demonstration listing in draft so production omits it', () => {
    const published = demonstrations.filter((file) => !/^draft: true\r?$/m.test(frontmatter(file)));
    expect(published.map((file) => path.relative(root, file))).toEqual([]);
  });

  it('no longer generates a demonstration calendar feed', () => {
    expect(existsSync(path.join(root, 'src/pages/calendar/demonstration.ics.ts'))).toBe(false);
  });

  it('redirects retired demonstration URLs', () => {
    const firebase = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    const redirects: { source?: string; regex?: string; destination: string; type: number }[] = firebase.hosting.redirects;
    const target = (url: string) =>
      redirects.find(
        (rule) => rule.source === url || (rule.regex !== undefined && new RegExp(rule.regex).test(url)),
      );
    expect(target('/calendar/demonstration.ics')).toMatchObject({ destination: '/calendar/', type: 301 });
    expect(target('/calendar/demonstration-member-social/')).toMatchObject({ destination: '/calendar/', type: 301 });
    expect(target('/volunteer/demonstration-hall-cleanup/')).toMatchObject({ destination: '/volunteer/', type: 301 });
    expect(target('/volunteer/mine/')).toBeUndefined();
  });
});
