import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { membershipMeetingSchedule } from '../src/lib/local-meetings';

const root = path.resolve(import.meta.dirname, '..');

function read(relative: string) {
  return readFileSync(path.join(root, relative), 'utf8');
}

describe('shared membership meeting schedule', () => {
  it('keeps one source-controlled record for reported local timing', () => {
    expect(membershipMeetingSchedule.title).toBe('General membership meetings');
    expect(membershipMeetingSchedule).not.toHaveProperty('qualification');
    expect(read('src/components/MembershipMeetingSchedule.astro')).not.toMatch(/Reported local schedule|before traveling/);
    expect(membershipMeetingSchedule.sessions).toHaveLength(2);
    expect(membershipMeetingSchedule.sessions[0]?.detail).toBe('at 7:00 p.m.');
    expect(membershipMeetingSchedule.sessions[1]?.detail).toContain('Board starts at 7:00 p.m.');
    expect(membershipMeetingSchedule.sessions[1]?.detail).toContain(
      'Confirm the membership meeting start time with the lodge',
    );
    expect(membershipMeetingSchedule.venue.street).toBe('305 North Main Street (Route 9)');
    expect(membershipMeetingSchedule.venue.street).not.toMatch(/\bNJ\b|087\d{2}/);
    expect(membershipMeetingSchedule.guideHref).toBe('/meetings/general-membership-meetings/');
  });

  it('renders through one reusable component on home, meetings, and the guide', () => {
    const component = read('src/components/MembershipMeetingSchedule.astro');
    const home = read('src/pages/index.astro');
    const meetings = read('src/pages/meetings/index.astro');
    const articlePage = read('src/components/ArticlePage.astro');

    expect(component).toContain("from '../lib/local-meetings'");
    expect(component).toContain('showGuideLink');
    expect(home).toContain('<MembershipMeetingSchedule emphasizeGuideLink');
    expect(home).toContain('Find your next meeting, bring an idea to the lodge, or lend a hand in Lacey.');
    expect(home).toContain('Browse without signing in.');
    const introAt = home.indexOf('Find your next meeting, bring an idea to the lodge, or lend a hand in Lacey.');
    const scheduleAt = home.indexOf('<MembershipMeetingSchedule emphasizeGuideLink');
    const learnAt = home.indexOf('href="/learn/"');
    expect(introAt).toBeGreaterThan(-1);
    expect(scheduleAt).toBeGreaterThan(introAt);
    expect(learnAt).toBeGreaterThan(scheduleAt);
    expect(meetings).toContain('<MembershipMeetingSchedule showGuideLink={false}');
    expect(meetings).not.toContain('Use this section to prepare for a meeting.');
    expect(articlePage).toContain("article.slug === 'general-membership-meetings'");
    expect(articlePage).toContain('showGuideLink={false}');
  });

  it('points the guide link only where it is not duplicated', () => {
    const component = read('src/components/MembershipMeetingSchedule.astro');
    expect(component).toContain('schedule.guideHref');
    expect(component).toContain('schedule.guideLabel');

    const site = read('src/lib/site.ts');
    expect(site).toContain("slug: 'general-membership-meetings'");
    expect(site).toContain('Your first general membership meeting');
    expect(site).toContain('Follow the agenda, know when to speak, and see how an idea reaches the floor.');
  });

  it('keeps the outlined moose mark decorative and theme-aware', () => {
    const mark = read('src/components/MooseMark.astro');
    const home = read('src/pages/index.astro');
    expect(mark).toContain('aria-hidden="true"');
    expect(mark).toContain('moose-outline-mask.png');
    expect(mark).toContain('bg-current');
    expect(mark).toContain('mask-image');
    expect(mark).not.toMatch(/animation|@keyframes|animate-/i);
    expect(home).toContain('<MooseMark');
    expect(home).toContain('text-navy-900');
    expect(home).toContain('dark:text-fog');
  });
});

