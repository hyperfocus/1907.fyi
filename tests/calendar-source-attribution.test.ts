import { describe, expect, it, vi } from 'vitest';
import { eventToSchedulable } from '../src/lib/events/occurrences';
import { EVENT_TIMEZONE, type CalendarEventDoc } from '../src/lib/events/types';
import {
  calendarEventInputSchema,
  hasSourceAttribution,
  parseCalendarEventInput,
  publicSourceText,
  todayInEventZone,
  toFirestorePayload,
  verificationAuditNote,
} from '../src/lib/events/validate';

const officialPublished = {
  title: 'General membership meeting',
  description: 'Regular membership meeting.',
  category: 'official',
  origin: 'lodge-official',
  startDate: '2027-01-12',
  timeKnown: true,
  startTime: '19:30',
  timezone: EVENT_TIMEZONE,
  repeats: 'none',
  exceptionDates: [],
  status: 'published',
  demonstration: false,
  sourceType: 'lodge-notice',
  verificationStatus: 'verified',
  verifiedDate: '2026-12-16',
};

function issues(raw: Record<string, unknown>) {
  const result = calendarEventInputSchema.safeParse(raw);
  return result.success ? [] : result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
}

describe('calendar source attribution', () => {
  it('publishes verified official information from an offline source without a link', () => {
    const parsed = parseCalendarEventInput({
      ...officialPublished,
      sourceUrl: null,
      sourceMedium: 'offline',
      sourceAttribution: '  Notice posted in the lodge, December 20, 2026  ',
    });
    expect(parsed.sourceAttribution).toBe('Notice posted in the lodge, December 20, 2026');
    const payload = toFirestorePayload(parsed, { createdAt: 'c', updatedAt: 'u' });
    expect(payload).toMatchObject({ sourceUrl: null, sourceMedium: 'offline', sourceAttribution: 'Notice posted in the lodge, December 20, 2026' });
  });

  it('publishes information an authorized editor confirmed directly, with an optional link', () => {
    expect(
      issues({ ...officialPublished, sourceMedium: 'direct-confirmation', sourceAttribution: 'Confirmed with the lodge Secretary, December 22, 2026' }),
    ).toEqual([]);
    expect(
      issues({
        ...officialPublished,
        sourceMedium: 'offline',
        sourceAttribution: 'Printed bulletin, January 2027',
        sourceUrl: 'https://example.com/scan',
      }),
    ).toEqual([]);
  });

  it('requires a description for an offline source or direct confirmation, and a link for an online one', () => {
    expect(issues({ ...officialPublished, sourceMedium: 'offline' })).toEqual([
      expect.objectContaining({ path: 'sourceAttribution', message: expect.stringMatching(/offline source/) }),
    ]);
    expect(issues({ ...officialPublished, sourceMedium: 'direct-confirmation', sourceAttribution: '' })).toEqual([
      expect.objectContaining({ path: 'sourceAttribution', message: expect.stringMatching(/direct confirmation/) }),
    ]);
    expect(issues({ ...officialPublished, sourceMedium: 'online', sourceAttribution: 'Lodge website' })).toEqual([
      expect.objectContaining({ path: 'sourceUrl' }),
    ]);
    // Events saved before sourceMedium existed are online sources and keep needing their link.
    expect(issues({ ...officialPublished })).toEqual([expect.objectContaining({ path: 'sourceUrl' })]);
    expect(issues({ ...officialPublished, sourceUrl: 'https://example.com/notice' })).toEqual([]);
  });

  it('requires attribution for any verified event, not only official ones', () => {
    const independent = { ...officialPublished, category: 'social', origin: 'independent', status: 'draft' };
    expect(issues(independent)).toEqual([expect.objectContaining({ path: 'sourceUrl' })]);
    expect(issues({ ...independent, sourceMedium: 'offline', sourceAttribution: 'Flyer at the bar, January 2027' })).toEqual([]);
    expect(issues({ ...independent, verificationStatus: 'unverified', verifiedDate: null })).toEqual([]);
  });

  it('keeps contact details and fragments out of the public description', () => {
    const offline = { ...officialPublished, sourceMedium: 'offline' };
    expect(issues({ ...offline, sourceAttribution: 'Ask secretary@example.org' })).toEqual([
      expect.objectContaining({ path: 'sourceAttribution', message: expect.stringMatching(/not an email address or phone number/) }),
    ]);
    expect(issues({ ...offline, sourceAttribution: 'Call (856) 555-0142' })).toEqual([
      expect.objectContaining({ path: 'sourceAttribution', message: expect.stringMatching(/phone number/) }),
    ]);
    expect(issues({ ...offline, sourceAttribution: 'ok' })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'sourceAttribution', message: expect.stringMatching(/at least 3/) })]),
    );
    expect(issues({ ...offline, sourceAttribution: 'x'.repeat(241) })).not.toEqual([]);
    expect(issues({ ...offline, sourceAttribution: 'Bulletin no. 2027-01, page 4' })).toEqual([]);
  });

  it('still refuses verified member-reported information and unverified official publication', () => {
    const attributed = { sourceMedium: 'direct-confirmation', sourceAttribution: 'Confirmed with the lodge Administrator' };
    expect(
      issues({ ...officialPublished, ...attributed, origin: 'member-reported', category: 'social', sourceType: 'member-report' }),
    ).toEqual([expect.objectContaining({ path: 'verificationStatus' })]);
    expect(issues({ ...officialPublished, ...attributed, verificationStatus: 'needs-review', verifiedDate: null })).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'verificationStatus' }), expect.objectContaining({ path: 'verifiedDate' })]),
    );
  });

  it('describes the source to readers and in calendar cards', () => {
    expect(publicSourceText({ sourceMedium: 'offline', sourceAttribution: 'Notice posted in the lodge' })).toBe(
      'Offline source: Notice posted in the lodge',
    );
    expect(publicSourceText({ sourceMedium: 'direct-confirmation', sourceAttribution: 'Confirmed with the lodge Secretary' })).toBe(
      'Confirmed directly by an authorized editor: Confirmed with the lodge Secretary',
    );
    expect(publicSourceText({ sourceUrl: 'https://example.com/notice' })).toBeNull();
    expect(hasSourceAttribution({ sourceMedium: 'offline', sourceAttribution: '  ' })).toBe(false);

    const event = {
      id: 'evt',
      ...parseCalendarEventInput({ ...officialPublished, sourceMedium: 'offline', sourceAttribution: 'Notice posted in the lodge' }),
      createdAt: null,
      updatedAt: null,
    } as unknown as CalendarEventDoc;
    expect(eventToSchedulable(event)).toMatchObject({ sourceTitle: 'Offline source: Notice posted in the lodge', sourceUrl: undefined });
  });

  it('dates verification in America/New_York and never later than today', () => {
    // 11:30 PM in New York on December 24 is already December 25 in UTC.
    const lateEvening = new Date('2026-12-25T04:30:00Z');
    expect(todayInEventZone(lateEvening)).toBe('2026-12-24');
    expect(todayInEventZone(new Date('2026-07-04T03:59:00Z'))).toBe('2026-07-03');

    vi.useFakeTimers({ now: lateEvening, toFake: ['Date'] });
    try {
      const offline = { ...officialPublished, sourceMedium: 'offline', sourceAttribution: 'Notice posted in the lodge' };
      expect(issues({ ...offline, verifiedDate: '2026-12-24' })).toEqual([]);
      expect(issues({ ...offline, verifiedDate: '2026-11-02' })).toEqual([]);
      expect(issues({ ...offline, verifiedDate: '2026-12-25' })).toEqual([
        expect.objectContaining({ path: 'verifiedDate', message: expect.stringMatching(/later than today/) }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('records what each verification rests on in the audit summary', () => {
    const before = { verificationStatus: 'needs-review', verifiedDate: null, sourceUrl: null, sourceMedium: null, sourceAttribution: null };
    expect(
      verificationAuditNote(before, {
        verificationStatus: 'verified',
        verifiedDate: '2026-12-22',
        sourceMedium: 'direct-confirmation',
        sourceAttribution: 'Confirmed with the lodge Secretary',
      }),
    ).toBe(" Verified 2026-12-22 by this editor's direct confirmation (Confirmed with the lodge Secretary).");
    expect(
      verificationAuditNote(null, {
        verificationStatus: 'verified',
        verifiedDate: '2026-12-20',
        sourceMedium: 'offline',
        sourceAttribution: 'Notice posted in the lodge',
      }),
    ).toBe(' Verified 2026-12-20 from an offline source (Notice posted in the lodge).');
    const verified = { verificationStatus: 'verified', verifiedDate: '2026-12-20', sourceUrl: 'https://example.com/n' };
    expect(verificationAuditNote(verified, verified)).toBe('');
    expect(verificationAuditNote(verified, { ...verified, verificationStatus: 'needs-review', verifiedDate: null })).toBe(
      ' Verification changed to needs-review.',
    );
  });
});
