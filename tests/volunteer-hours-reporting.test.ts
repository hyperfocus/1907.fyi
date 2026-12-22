import { describe, expect, it } from 'vitest';
import {
  MAX_ACTIVITY_DESCRIPTION,
  activityTypes,
  reportingAssistance,
  reportingSummaryText,
  suggestActivityType,
  suggestedActivityDescription,
} from '../src/lib/volunteers/hours-reporting';
import { volunteerHoursReporting } from '../src/lib/volunteer-hours';

describe('volunteer hours reporting assistance', () => {
  it('suggests Lodge Volunteer Activity for lodge work, including the unset default', () => {
    expect(suggestActivityType({ serviceScope: 'lodge', groupId: null, origin: 'lodge-official' })?.label).toBe(activityTypes.lodge);
    expect(suggestActivityType({ groupId: null, origin: 'lodge-official' } as never)?.key).toBe('lodge');
  });

  it('suggests Heart of the Community only for community service a lodge group organized', () => {
    expect(suggestActivityType({ serviceScope: 'community', groupId: 'hotc', origin: 'lodge-official' })?.label).toBe(
      activityTypes.community,
    );
    expect(suggestActivityType({ serviceScope: 'community', groupId: null, origin: 'lodge-official' })).toBeNull();
    expect(suggestActivityType({ serviceScope: 'community', groupId: 'hotc', origin: 'independent' as never })).toBeNull();
  });

  it('writes a description that fits the 250-character field and claims no hours', () => {
    const text = suggestedActivityDescription({ title: 'Friday kitchen', role: 'Line cook' });
    expect(text).toBe('Volunteered as Line cook with Friday kitchen for Lacey Moose Lodge #1907.');
    expect(suggestedActivityDescription({ title: 'x'.repeat(400), role: null })).toHaveLength(MAX_ACTIVITY_DESCRIPTION);
    expect(text).not.toMatch(/hour/i);
  });

  it('points to Moose International and the guide, labeling the type a suggestion', () => {
    const assistance = reportingAssistance({
      opportunity: { title: 'Friday kitchen', serviceScope: 'lodge', groupId: 'kitchen', origin: 'lodge-official' },
      date: 'Friday, November 6, 2026',
      role: null,
      sponsor: 'Kitchen Committee',
    });
    expect(assistance.portalUrl).toBe('https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx');
    expect(assistance.portalUrl).toBe(volunteerHoursReporting.portalUrl);
    expect(assistance.guideHref).toBe('/learn/volunteer-hours/');
    expect(reportingSummaryText(assistance)).toContain('Suggested activity type: Lodge Volunteer Activity');
    expect(reportingSummaryText(assistance)).toContain('Sponsoring group: Kitchen Committee');
  });
});
