import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bottomNav, isCurrent, learningTopics, lodgeGuides, meetingTopics, moreNav, primaryNav, quickLinks, secondaryNav } from '../src/lib/site';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

describe('site navigation', () => {
  it('puts Home, Calendar, Learn and Get Involved in the mobile bottom bar, before More', () => {
    expect(bottomNav.map((item) => item.label)).toEqual(['Home', 'Calendar', 'Learn', 'Get Involved']);
    expect(bottomNav.map((item) => item.href)).toEqual(['/', '/calendar/', '/learn/', '/get-involved/']);
    expect(read('src/components/BottomNav.astro')).toMatch(/<Icon name="more" \/>\s*More/);
  });

  it('keeps Updates in both More menus at its original address', () => {
    expect(primaryNav.map((item) => item.label)).toEqual(['Calendar', 'Our Lodge', 'Learn', 'Meetings', 'Get Involved', 'Resources']);
    expect(secondaryNav.map((item) => item.label)).toEqual(['Updates', 'About']);
    for (const items of [secondaryNav, moreNav]) {
      expect(items.find((item) => item.href === '/updates/')?.label).toBe('Updates');
    }
    expect([...primaryNav, ...secondaryNav, ...moreNav, ...bottomNav].every((item) => !/election/i.test(item.href))).toBe(true);
  });

  it('links Our Lodge to distinct existing guides and puts the directory on the homepage', () => {
    expect(primaryNav.find((item) => item.label === 'Our Lodge')?.href).toBe('/our-lodge/');
    const guides = lodgeGuides.flatMap((group) => group.links.map((link) => link.slug));
    const topics = new Set([...learningTopics, ...meetingTopics].map((item) => item.slug));
    expect(new Set(guides).size).toBe(guides.length);
    for (const slug of guides) expect(topics.has(slug)).toBe(true);
    expect(quickLinks.some((item) => item.href === '/learn/leadership-directory/')).toBe(true);
  });

  it('keeps More compact and free of destinations already in the bottom bar or header', () => {
    expect(moreNav.map((item) => item.label)).toEqual(['Our Lodge', 'Meetings', 'Resources', 'Updates', 'About', 'Install the app']);
    for (const item of moreNav) expect(Object.keys(item).sort()).toEqual(['href', 'label']);
    const hrefs = moreNav.map((item) => item.href);
    for (const href of ['/', '/calendar/', '/learn/', '/get-involved/', '/search/', '/account/', '/account/notifications/']) {
      expect(hrefs).not.toContain(href);
    }
    expect(read('src/components/BottomNav.astro')).not.toContain('item.description');
  });

  it('uses the same section labels on desktop as on mobile', () => {
    const desktop = [...primaryNav, ...secondaryNav].map((item) => item.label);
    for (const label of ['Calendar', 'Learn', 'Get Involved', ...moreNav.map((item) => item.label).filter((label) => label !== 'Install the app')]) {
      expect(desktop).toContain(label);
    }
  });

  it('treats the volunteer board as part of Get Involved', () => {
    expect(isCurrent('/volunteer/', '/get-involved/')).toBe(true);
    expect(isCurrent('/volunteer/dashboard/', '/get-involved/')).toBe(true);
    expect(isCurrent('/learn/', '/get-involved/')).toBe(false);
  });

  it('leads Get Involved with Committees, Volunteer Opportunities and Share Your Skills', () => {
    const page = read('src/pages/get-involved/index.astro');
    const order = ['data-get-involved="committees"', 'data-get-involved="volunteer"', 'data-get-involved="skills"'].map((marker) =>
      page.indexOf(marker),
    );
    expect(order.every((index) => index > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[2]).toBeLessThan(page.indexOf('<TopicList'));
    for (const href of ['/get-involved/committees/', '/volunteer/', '/account/skills/']) expect(page).toContain(`href="${href}"`);
  });
});
