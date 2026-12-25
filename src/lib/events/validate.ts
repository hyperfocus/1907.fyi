import { z } from 'astro/zod';
import { isGroupId } from '../organization/operations/types';
import { eventCategories } from './categories';
import {
  EVENT_TIMEZONE,
  eventOrigins,
  eventPublicationStatuses,
  eventSourceTypes,
  eventVerificationStatuses,
  firestoreRepeatIntervals,
  ordinalWeeks,
  type CalendarEventRecord,
  type Weekday,
} from './types';

const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealCalendarDate, { message: 'Must be a real calendar date' });

const clockTime = z.string().regex(/^\d{2}:\d{2}$/);

const httpUrl = z
  .url()
  .refine((value) => /^https?:\/\//i.test(value), { message: 'Source URL must be http or https' });

export function isRealCalendarDate(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function isHttpOrHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function requiresOfficialSource(origin: string, category: string): boolean {
  return origin === 'lodge-official' || category === 'official';
}

export const calendarEventInputSchema = z
  .object({
    title: z.string().min(3).max(160),
    description: z.string().min(8).max(4000),
    category: z.enum(eventCategories),
    origin: z.enum(eventOrigins),
    startDate: calendarDate,
    endDate: calendarDate.nullable().optional(),
    timeKnown: z.boolean(),
    startTime: clockTime.nullable().optional(),
    endTime: clockTime.nullable().optional(),
    location: z.string().max(240).nullable().optional(),
    timezone: z.literal(EVENT_TIMEZONE),
    repeats: z.enum(firestoreRepeatIntervals),
    repeatUntil: calendarDate.nullable().optional(),
    weekday: z.number().int().min(0).max(6).nullable().optional(),
    ordinalWeek: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(-1)]).nullable().optional(),
    exceptionDates: z.array(calendarDate).max(100).default([]),
    status: z.enum(eventPublicationStatuses),
    cancellationNotice: z.string().max(1000).nullable().optional(),
    demonstration: z.literal(false),
    sourceUrl: httpUrl.nullable().optional(),
    sourceType: z.enum(eventSourceTypes).nullable().optional(),
    verificationStatus: z.enum(eventVerificationStatuses),
    verifiedDate: calendarDate.nullable().optional(),
    groupId: z.string().refine(isGroupId, { message: 'Choose a listed committee or group' }).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.timeKnown) {
      if (!data.startTime) {
        ctx.addIssue({ code: 'custom', message: 'startTime is required when timeKnown is true', path: ['startTime'] });
      }
      if (data.startTime && data.endTime && data.startTime > data.endTime && (!data.endDate || data.endDate === data.startDate)) {
        ctx.addIssue({
          code: 'custom',
          message: 'endTime must be after startTime on the same day',
          path: ['endTime'],
        });
      }
    } else if (data.startTime || data.endTime) {
      ctx.addIssue({
        code: 'custom',
        message: 'Do not invent times when timeKnown is false',
        path: ['startTime'],
      });
    }

    if (data.endDate && data.endDate < data.startDate) {
      ctx.addIssue({ code: 'custom', message: 'endDate cannot be before startDate', path: ['endDate'] });
    }

    if (data.repeats !== 'none') {
      if (!data.repeatUntil) {
        ctx.addIssue({ code: 'custom', message: 'repeatUntil is required for recurring events', path: ['repeatUntil'] });
      } else if (data.repeatUntil < data.startDate) {
        ctx.addIssue({ code: 'custom', message: 'repeatUntil cannot be before startDate', path: ['repeatUntil'] });
      }
      if (data.endDate && data.endDate !== data.startDate) {
        ctx.addIssue({
          code: 'custom',
          message: 'Recurring events use a single-day span; set endDate equal to startDate or omit it',
          path: ['endDate'],
        });
      }
    }

    if (data.repeats === 'monthly-weekday') {
      if (data.weekday == null) {
        ctx.addIssue({ code: 'custom', message: 'weekday is required for monthly-weekday', path: ['weekday'] });
      }
      if (data.ordinalWeek == null || !ordinalWeeks.includes(data.ordinalWeek as (typeof ordinalWeeks)[number])) {
        ctx.addIssue({ code: 'custom', message: 'ordinalWeek is required for monthly-weekday', path: ['ordinalWeek'] });
      }
    }

    for (const exception of data.exceptionDates) {
      if (!isRealCalendarDate(exception)) {
        ctx.addIssue({ code: 'custom', message: `Invalid exception date ${exception}`, path: ['exceptionDates'] });
      }
    }

    // Member-reported information is never verified official lodge information.
    if (data.origin === 'member-reported') {
      if (data.category === 'official') {
        ctx.addIssue({
          code: 'custom',
          message: 'Member-reported listings cannot use the official category',
          path: ['category'],
        });
      }
      if (data.verificationStatus === 'verified') {
        ctx.addIssue({
          code: 'custom',
          message: 'Member-reported information cannot be marked verified',
          path: ['verificationStatus'],
        });
      }
      if (data.sourceType === 'lodge-notice' || data.sourceType === 'moose-international') {
        ctx.addIssue({
          code: 'custom',
          message: 'Member-reported events cannot claim lodge or Moose International source types',
          path: ['sourceType'],
        });
      }
    }

    const publicStatus = data.status === 'published' || data.status === 'cancelled';
    if (publicStatus && requiresOfficialSource(data.origin, data.category)) {
      if (!data.sourceUrl || !isHttpOrHttpsUrl(data.sourceUrl)) {
        ctx.addIssue({ code: 'custom', message: 'Official events need an http(s) source URL', path: ['sourceUrl'] });
      }
      if (data.verificationStatus !== 'verified') {
        ctx.addIssue({
          code: 'custom',
          message: 'Official events must be verified before publish/cancel',
          path: ['verificationStatus'],
        });
      }
      if (!data.verifiedDate) {
        ctx.addIssue({ code: 'custom', message: 'verifiedDate required for official publish/cancel', path: ['verifiedDate'] });
      }
    } else if (data.verificationStatus === 'verified') {
      if (!data.verifiedDate) {
        ctx.addIssue({ code: 'custom', message: 'verifiedDate required when verified', path: ['verifiedDate'] });
      }
      if (data.origin === 'lodge-official' && (!data.sourceUrl || !isHttpOrHttpsUrl(data.sourceUrl))) {
        ctx.addIssue({ code: 'custom', message: 'Verified lodge-official events need a source URL', path: ['sourceUrl'] });
      }
    }

    if (data.status === 'cancelled' && !(data.cancellationNotice && data.cancellationNotice.trim().length >= 8)) {
      ctx.addIssue({
        code: 'custom',
        message: 'cancellationNotice required when cancelled',
        path: ['cancellationNotice'],
      });
    }
  });

export type CalendarEventInput = z.infer<typeof calendarEventInputSchema>;

export function parseCalendarEventInput(raw: unknown): CalendarEventInput {
  return calendarEventInputSchema.parse(raw);
}

/** Public Firestore payload — no administrative UIDs. */
export function toFirestorePayload(
  input: CalendarEventInput,
  meta: { createdAt: unknown; updatedAt: unknown },
): Omit<CalendarEventRecord, 'createdAt' | 'updatedAt'> & {
  createdAt: unknown;
  updatedAt: unknown;
} {
  return {
    title: input.title.trim(),
    description: input.description.trim(),
    category: input.category,
    origin: input.origin,
    startDate: input.startDate,
    endDate: input.endDate ?? null,
    timeKnown: input.timeKnown,
    startTime: input.timeKnown ? (input.startTime ?? null) : null,
    endTime: input.timeKnown ? (input.endTime ?? null) : null,
    location: input.location?.trim() ? input.location.trim() : null,
    timezone: EVENT_TIMEZONE,
    repeats: input.repeats,
    repeatUntil: input.repeats === 'none' ? null : (input.repeatUntil ?? null),
    weekday: input.repeats === 'monthly-weekday' ? ((input.weekday ?? null) as Weekday | null) : null,
    ordinalWeek: input.repeats === 'monthly-weekday' ? (input.ordinalWeek ?? null) : null,
    exceptionDates: [...input.exceptionDates].sort(),
    status: input.status,
    cancellationNotice: input.status === 'cancelled' ? (input.cancellationNotice ?? null) : null,
    demonstration: false,
    sourceUrl: input.sourceUrl ?? null,
    sourceType: input.sourceType ?? null,
    verificationStatus: input.verificationStatus,
    verifiedDate: input.verifiedDate ?? null,
    groupId: input.groupId ?? null,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

export function safeSourceHref(url: string | null | undefined): string | null {
  if (!url || !isHttpOrHttpsUrl(url)) return null;
  return url;
}
