import { describe, expect, it } from 'vitest';
import { VOLUNTEER_TIMEZONE } from '../src/lib/volunteers/types';
import {
  canTransitionOpportunity,
  deriveCapacityStatus,
  parseVolunteerOpportunityInput,
  toOpportunityFirestorePayload,
} from '../src/lib/volunteers/validate';

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Kitchen setup help',
    description: 'Need four members to set tables before the dinner.',
    kind: 'preparation',
    origin: 'independent',
    startDate: '2027-03-15',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '18:00',
    location: 'Social Quarters',
    timezone: VOLUNTEER_TIMEZONE,
    skills: 'Comfort lifting trays',
    volunteersRequested: 4,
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
    ...overrides,
  };
}

describe('volunteer opportunity validation', () => {
  it('accepts a draft opportunity and keeps confirmedCount at zero on create payload', () => {
    const input = parseVolunteerOpportunityInput(baseInput());
    const payload = toOpportunityFirestorePayload(input, { createdAt: 't0', updatedAt: 't1' }, 0);
    expect(payload.status).toBe('draft');
    expect(payload.confirmedCount).toBe(0);
    expect(payload.demonstration).toBe(false);
    expect(payload.hasRegistrationHistory).toBe(false);
    expect(payload.registrationClosesAt).toBeInstanceOf(Date);
  });

  it('derives filled when capacity is met and reopens when a seat frees', () => {
    expect(deriveCapacityStatus('open', 4, 4)).toBe('filled');
    expect(deriveCapacityStatus('filled', 3, 4)).toBe('open');
    expect(deriveCapacityStatus('cancelled', 4, 4)).toBe('cancelled');
  });

  it('blocks invalid lifecycle transitions', () => {
    expect(canTransitionOpportunity('archived', 'open', { confirmedCount: 0, volunteersRequested: 2 })).toBe(false);
    expect(canTransitionOpportunity('draft', 'open', { confirmedCount: 0, volunteersRequested: 2 })).toBe(true);
    expect(canTransitionOpportunity('open', 'filled', { confirmedCount: 1, volunteersRequested: 2 })).toBe(false);
    expect(canTransitionOpportunity('open', 'filled', { confirmedCount: 2, volunteersRequested: 2 })).toBe(true);
  });

  it('requires a cancellation notice and rejects invented times', () => {
    expect(() =>
      parseVolunteerOpportunityInput(
        baseInput({ status: 'cancelled', cancellationNotice: 'short', timeKnown: true, startTime: '16:00' }),
      ),
    ).toThrow();
    expect(() =>
      parseVolunteerOpportunityInput(baseInput({ timeKnown: false, startTime: '16:00' })),
    ).toThrow(/invent times/i);
  });

  it('requires verified lodge-official sources before opening', () => {
    expect(() =>
      parseVolunteerOpportunityInput(
        baseInput({
          origin: 'lodge-official',
          status: 'open',
          verificationStatus: 'unverified',
          sourceUrl: 'https://example.com/notice',
        }),
      ),
    ).toThrow();
  });
});
