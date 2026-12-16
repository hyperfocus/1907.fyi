import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authorityInfo } from '../src/lib/authority';
import { authorityLevels } from '../src/lib/schemas';
import { mission } from '../src/lib/brand';
import { independenceDisclaimer, site } from '../src/lib/site';

describe('authority labels', () => {
  it('describes every authority level', () => {
    for (const level of authorityLevels) {
      expect(authorityInfo[level].label.length).toBeGreaterThan(3);
      expect(authorityInfo[level].description.length).toBeGreaterThan(20);
    }
  });
});

describe('independence disclaimer', () => {
  it('uses the required wording', () => {
    expect(independenceDisclaimer).toBe(
      '1907.fyi is an independent educational and community resource created for members of Lacey Moose Lodge #1907. It is not an official website of Lacey Moose Lodge or Moose International and is not affiliated with or endorsed by either organization.',
    );
  });
});

describe('mission', () => {
  it('uses the required wording', () => {
    expect(mission).toBe(
      '1907.fyi exists to inform, educate, and connect the members of Lacey Moose Lodge #1907 through reliable information, educational resources, and practical tools that encourage participation and strengthen our lodge community.',
    );
    expect(site.mission).toBe(mission);
  });
});

describe('service worker', () => {
  const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

  it('prefers the network for documents', () => {
    expect(source).toContain('network-first for documents');
    expect(source).toContain('networkFirstDocument');
    expect(source).not.toContain('cache-first for documents');
  });
});
