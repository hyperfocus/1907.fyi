import { describe, expect, it } from 'vitest';
import {
  containsPersonalContact,
  organizerContactLabelForVisibility,
  publicContactLabelForVisibility,
} from '../src/lib/volunteers/contact';
import { toOpportunityFirestorePayload, parseVolunteerOpportunityInput } from '../src/lib/volunteers/validate';

describe('volunteer contact privacy', () => {
  it('detects email addresses and phone-like values', () => {
    expect(containsPersonalContact('Ask at the bar')).toBe(false);
    expect(containsPersonalContact('member@example.com')).toBe(true);
    expect(containsPersonalContact('Call 555-123-4567')).toBe(true);
  });

  it('keeps public labels on the public document and organizers-only labels off it', () => {
    expect(publicContactLabelForVisibility('public', 'Ask at the bar')).toBe('Ask at the bar');
    expect(publicContactLabelForVisibility('organizers-only', 'House Committee')).toBeNull();
    expect(organizerContactLabelForVisibility('organizers-only', 'House Committee')).toBe('House Committee');
    expect(organizerContactLabelForVisibility('public', 'Ask at the bar')).toBeNull();
  });

  it('serializes organizers-only contact as a null public label', () => {
    const input = parseVolunteerOpportunityInput({
      title: 'Hall setup',
      description: 'Help set the hall before dinner.',
      kind: 'preparation',
      origin: 'independent',
      startDate: '2027-06-01',
      endDate: null,
      timeKnown: false,
      startTime: null,
      endTime: null,
      location: null,
      timezone: 'America/New_York',
      skills: null,
      volunteersRequested: 2,
      status: 'draft',
      cancellationNotice: null,
      contactVisibility: 'organizers-only',
      contactLabel: 'House Committee desk',
      demonstration: false,
      sourceUrl: null,
      sourceType: null,
      verificationStatus: 'unverified',
      verifiedDate: null,
      relatedCalendarEventId: null,
    });
    const payload = toOpportunityFirestorePayload(input, { createdAt: null, updatedAt: null }, 0);
    expect(payload.contactVisibility).toBe('organizers-only');
    expect(payload.contactLabel).toBeNull();
  });
});
