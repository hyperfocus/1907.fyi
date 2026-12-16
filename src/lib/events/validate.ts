import { z } from 'astro/zod';
import { eventCategories } from '../schemas';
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

const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const clockTime = z.string().regex(/^\d{2}:\d{2}$/);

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
    sourceUrl: z.url().nullable().optional(),
    sourceType: z.enum(eventSourceTypes).nullable().optional(),
    verificationStatus: z.enum(eventVerificationStatuses),
    verifiedDate: calendarDate.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.timeKnown) {
      if (!data.startTime) {
        ctx.addIssue({ code: 'custom', message: 'startTime is required when timeKnown is true', path: ['startTime'] });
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
    }
    if (data.repeats === 'monthly-weekday') {
      if (data.weekday == null) {
        ctx.addIssue({ code: 'custom', message: 'weekday is required for monthly-weekday', path: ['weekday'] });
      }
      if (data.ordinalWeek == null || !ordinalWeeks.includes(data.ordinalWeek as (typeof ordinalWeeks)[number])) {
        ctx.addIssue({ code: 'custom', message: 'ordinalWeek is required for monthly-weekday', path: ['ordinalWeek'] });
      }
    }
    if ((data.status === 'published' || data.status === 'cancelled') && data.verificationStatus === 'verified') {
      if (!data.verifiedDate) {
        ctx.addIssue({ code: 'custom', message: 'verifiedDate required when verified', path: ['verifiedDate'] });
      }
      if (data.origin === 'lodge-official' && !data.sourceUrl) {
        ctx.addIssue({ code: 'custom', message: 'Official events need a source URL', path: ['sourceUrl'] });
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

/** Shape stored in Firestore (timestamps and uids added by the writer). */
export function toFirestorePayload(
  input: CalendarEventInput,
  meta: { createdByUid: string; updatedByUid: string; createdAt: unknown; updatedAt: unknown },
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
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    createdByUid: meta.createdByUid,
    updatedByUid: meta.updatedByUid,
  };
}
