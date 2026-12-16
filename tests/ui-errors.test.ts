import { describe, expect, it } from 'vitest';
import { ZodError, z } from 'astro/zod';
import { fieldErrorsFromZod, humanizeError, humanizeIssue } from '../src/lib/ui/errors';
import { calendarEventInputSchema } from '../src/lib/events/validate';

describe('ui error messages', () => {
  it('turns Zod too-small issues into plain language', () => {
    const result = z.string().min(3).safeParse('');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(humanizeIssue(result.error.issues[0]!)).toBe('Enter at least 3 characters.');
  });

  it('maps calendar validation failures to field messages without raw JSON', () => {
    const result = calendarEventInputSchema.safeParse({
      title: 'ab',
      description: 'short',
      category: 'official',
      origin: 'lodge-official',
      startDate: '2027-01-12',
      timeKnown: false,
      timezone: 'America/New_York',
      repeats: 'none',
      exceptionDates: [],
      status: 'draft',
      demonstration: false,
      verificationStatus: 'unverified',
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    const fields = fieldErrorsFromZod(result.error);
    expect(fields.some((item) => item.field === 'title')).toBe(true);
    expect(fields.every((item) => !item.message.includes('"code"'))).toBe(true);
    expect(humanizeError(result.error)).not.toMatch(/ZodError|\[\{/);
  });

  it('humanizes plain Error instances', () => {
    expect(humanizeError(new Error('Firestore is not configured in this build'))).toBe(
      'Firestore is not configured in this build.',
    );
    expect(humanizeError(new ZodError([]))).toBe('Please check the form and try again.');
  });
});
