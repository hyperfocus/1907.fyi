import { describe, expect, it } from 'vitest';
import type { VolunteerOpportunityDoc } from '../../../../src/lib/volunteers/types';
import {
  findVolunteerDuplicates,
  isRestrictedFacebookSource,
  volunteerReviewChecklist,
  volunteerReviewUrl,
} from './volunteers.js';

function opportunity(overrides: Partial<VolunteerOpportunityDoc> = {}): VolunteerOpportunityDoc {
  return {
    id: 'opp-1',
    title: 'Kitchen cleanup',
    description: 'Wash dishes after the Friday dinner.',
    kind: 'cleanup',
    origin: 'independent',
    startDate: '2027-03-19',
    endDate: null,
    timeKnown: false,
    startTime: null,
    endTime: null,
    location: 'Lodge kitchen',
    timezone: 'America/New_York',
    skills: null,
    volunteersRequested: 4,
    confirmedCount: 0,
    status: 'draft',
    cancellationNotice: null,
    contactVisibility: 'none',
    contactLabel: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    groupId: null,
    serviceScope: 'lodge',
    registrationClosesAt: null,
    hasRegistrationHistory: false,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('volunteer MCP helpers', () => {
  it('recognizes restricted Facebook group links', () => {
    expect(isRestrictedFacebookSource('https://www.facebook.com/groups/example')).toBe(true);
    expect(isRestrictedFacebookSource('https://fb.com/groups/example')).toBe(true);
    expect(isRestrictedFacebookSource('HTTPS://M.FACEBOOK.COM/groups/example')).toBe(true);
    expect(isRestrictedFacebookSource('https://l.m.facebook.com/groups/example')).toBe(true);
    expect(isRestrictedFacebookSource('https://lodge.example/notice')).toBe(false);
    expect(isRestrictedFacebookSource('ftp://www.facebook.com/groups/example')).toBe(false);
  });

  it('flags a similar title on the same date and ignores archived records', () => {
    const matches = findVolunteerDuplicates(
      [opportunity(), opportunity({ id: 'opp-2', title: 'Hall setup', startDate: '2027-03-20' }), opportunity({ id: 'opp-3', status: 'archived' })],
      { title: 'Kitchen Cleanup!', startDate: '2027-03-19' },
    );
    expect(matches.map((item) => item.id)).toEqual(['opp-1']);
  });

  it('asks for missing review items without inventing them', () => {
    const checklist = volunteerReviewChecklist(opportunity({ serviceScope: null, groupId: null }), {
      restrictedSourceUrl: 'https://www.facebook.com/groups/example',
      sourceReleaseConfirmed: false,
    });
    expect(checklist.some((item) => item.includes('lodge service or community service'))).toBe(true);
    expect(checklist.some((item) => item.includes('restricted Facebook source'))).toBe(true);
    expect(volunteerReviewUrl({ siteOrigin: 'https://1907.example.test' }, 'opp-1')).toBe(
      'https://1907.example.test/admin/volunteers/?edit=opp-1',
    );
  });
});
