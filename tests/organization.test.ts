import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const article = readFileSync('src/content/articles/committees.md', 'utf8');
const profiles = article.split('committeeProfiles:\n')[1].split('\nrelated:')[0]
  .split('\n').map((line) => JSON.parse(line.trim().slice(2)) as Record<string, string>);

describe('standing committee directory', () => {
  it('keeps every standing committee addressable once', () => {
    expect(profiles.map((profile) => profile.id).sort()).toEqual([
      'activities', 'application-review', 'communications', 'financial-review',
      'government-relations', 'heart-of-the-community', 'loss-prevention',
      'membership', 'moose-charities', 'moose-legion', 'ritual',
    ]);
  });

  it('keeps special composition rules visible', () => {
    const structure = (id: string) => profiles.find((profile) => profile.id === id)?.structure;
    expect(structure('financial-review')).toContain('Chaplain');
    expect(structure('loss-prevention')).toContain('One Year Trustee');
    expect(structure('loss-prevention')).toContain('one Trustee');
    expect(structure('moose-legion')).toContain('active Moose Legion members');
  });
});
