import { describe, expect, it } from 'vitest';
import * as reporting from '../src/lib/volunteers/hours-reporting';
import {
  MAX_ACTIVITY_DESCRIPTION,
  reportingAssistance,
  reportingEligibilityNote,
  suggestedActivityDescription,
} from '../src/lib/volunteers/hours-reporting';
import { volunteerHoursReporting } from '../src/lib/volunteer-hours';

const officialTypes = /Lodge Volunteer Activity|Heart of the Community/i;

describe('volunteer hours reporting assistance', () => {
  it('writes a factual description that fits the 250-character field and claims no hours or eligibility', () => {
    const text = suggestedActivityDescription({ title: 'Friday kitchen', role: 'Line cook' });
    expect(text).toBe('Volunteered as Line cook with Friday kitchen for Lacey Moose Lodge #1907.');
    expect(suggestedActivityDescription({ title: 'x'.repeat(400), role: null })).toHaveLength(MAX_ACTIVITY_DESCRIPTION);
    expect(text).not.toMatch(/hour|qualif|eligib/i);
    expect(text).not.toMatch(officialTypes);
  });

  it('never suggests an official activity type, for lodge work, kitchen help, repairs, cleaning or community service', () => {
    for (const title of ['Friday kitchen', 'Roof repairs', 'Lodge cleaning', 'Holiday decorating', 'Food bank shift']) {
      const assistance = reportingAssistance({ opportunity: { title }, date: 'Friday, November 6, 2026', role: 'Helper', sponsor: 'Kitchen Committee' });
      expect(JSON.stringify(assistance)).not.toMatch(officialTypes);
      expect(Object.keys(assistance)).not.toContain('suggestion');
    }
    expect(Object.keys(reporting)).not.toEqual(expect.arrayContaining(['suggestActivityType']));
  });

  it('explains that eligibility and activity type may need confirmation, and attendance decides neither', () => {
    expect(reportingEligibilityNote).toMatch(/Attendance does not decide whether this activity can be reported/);
    expect(reportingEligibilityNote).toMatch(/may need confirmation/);
  });

  it('points to Moose International and the guide', () => {
    const assistance = reportingAssistance({
      opportunity: { title: 'Friday kitchen' },
      date: 'Friday, November 6, 2026',
      role: null,
      sponsor: 'Kitchen Committee',
    });
    expect(assistance.portalUrl).toBe('https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx');
    expect(assistance.portalUrl).toBe(volunteerHoursReporting.portalUrl);
    expect(assistance.guideHref).toBe('/learn/volunteer-hours/');
    expect(assistance.eligibilityNote).toBe(reportingEligibilityNote);
    expect(assistance.sponsor).toBe('Kitchen Committee');
  });
});
