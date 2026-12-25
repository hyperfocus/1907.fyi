import { z } from 'astro/zod';
import { isGroupId } from '../organization/operations/types';
import { eventCategories } from './categories';
import {
  EVENT_TIMEZONE,
  eventOrigins,
  eventPublicationStatuses,
  eventSourceMedia,
  eventSourceMediumLabels,
  eventSourceTypes,
  eventVerificationStatuses,
  firestoreRepeatIntervals,
  ordinalWeeks,
  SOURCE_ATTRIBUTION_MAX,
  type CalendarEventRecord,
  type EventSourceMedium,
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

/** Today in America/New_York as YYYY-MM-DD. */
export function todayInEventZone(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: EVENT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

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

/** Mirrors attributionSafe in firestore.rules: a public attribution names a role or document, not contact details. */
export function attributionHasContactDetails(value: string): boolean {
  return /@/.test(value) || /\d{3}\D{1,3}\d{3}\D{1,3}\d{4}/.test(value);
}

interface SourceFields {
  sourceUrl?: string | null;
  sourceMedium?: EventSourceMedium | null;
  sourceAttribution?: string | null;
}

/** Events saved before offline sources were supported have no medium; they were online sources. */
export function effectiveSourceMedium(data: SourceFields): EventSourceMedium {
  return data.sourceMedium ?? 'online';
}

/**
 * The source is attributed: an online source has an http(s) link; an offline source or a direct
 * confirmation is described, and its link is optional. Mirrors sourceAttributed in firestore.rules.
 */
export function hasSourceAttribution(data: SourceFields): boolean {
  if (effectiveSourceMedium(data) === 'online') return Boolean(data.sourceUrl && isHttpOrHttpsUrl(data.sourceUrl));
  return Boolean(data.sourceAttribution && data.sourceAttribution.trim().length >= 3);
}

/** Verified information, and official information shown to readers, needs an attributed source. */
export function requiresSourceAttribution(data: {
  origin: string;
  category: string;
  status: string;
  verificationStatus: string;
}): boolean {
  const publicStatus = data.status === 'published' || data.status === 'cancelled';
  return data.verificationStatus === 'verified' || (publicStatus && requiresOfficialSource(data.origin, data.category));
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
    sourceMedium: z.enum(eventSourceMedia).nullable().optional(),
    sourceAttribution: z
      .string()
      .max(SOURCE_ATTRIBUTION_MAX)
      .nullable()
      .optional()
      .transform((value) => (value?.trim() ? value.trim() : null)),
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

    if (data.sourceAttribution) {
      if (data.sourceAttribution.length < 3) {
        ctx.addIssue({ code: 'custom', message: 'Describe the source in at least 3 characters', path: ['sourceAttribution'] });
      }
      if (attributionHasContactDetails(data.sourceAttribution)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Name a role, meeting or document, not an email address or phone number',
          path: ['sourceAttribution'],
        });
      }
    }

    const publicStatus = data.status === 'published' || data.status === 'cancelled';
    const official = requiresOfficialSource(data.origin, data.category);
    if (publicStatus && official) {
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
    } else if (data.verificationStatus === 'verified' && !data.verifiedDate) {
      ctx.addIssue({ code: 'custom', message: 'verifiedDate required when verified', path: ['verifiedDate'] });
    }
    if (data.verificationStatus === 'verified' && data.verifiedDate && data.verifiedDate > todayInEventZone()) {
      ctx.addIssue({
        code: 'custom',
        message: 'The verification date cannot be later than today (America/New_York)',
        path: ['verifiedDate'],
      });
    }

    if (requiresSourceAttribution(data) && !hasSourceAttribution(data)) {
      if (effectiveSourceMedium(data) === 'online') {
        ctx.addIssue({
          code: 'custom',
          message: 'Add the http(s) source link, or choose an offline source or direct confirmation and describe it',
          path: ['sourceUrl'],
        });
      } else {
        ctx.addIssue({
          code: 'custom',
          message:
            data.sourceMedium === 'direct-confirmation'
              ? 'Describe the direct confirmation, such as who confirmed it and when (a role, not contact details)'
              : 'Describe the offline source, such as the posted notice, bulletin or meeting and its date',
          path: ['sourceAttribution'],
        });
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
    sourceMedium: input.sourceMedium ?? null,
    sourceAttribution: input.sourceAttribution ?? null,
    verificationStatus: input.verificationStatus,
    verifiedDate: input.verifiedDate ?? null,
    groupId: input.groupId ?? null,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

type VerificationFields = SourceFields & { verificationStatus: string; verifiedDate?: string | null };

/**
 * Audit wording for a change to what an event's verification rests on. The audit already records the
 * editor's uid, so for a direct confirmation it names who vouched for the information.
 */
export function verificationAuditNote(before: VerificationFields | null, after: VerificationFields): string {
  const keys = ['verificationStatus', 'verifiedDate', 'sourceUrl', 'sourceMedium', 'sourceAttribution'] as const;
  if (before && keys.every((key) => (before[key] ?? null) === (after[key] ?? null))) return '';
  if (after.verificationStatus !== 'verified') {
    return before?.verificationStatus === 'verified' ? ` Verification changed to ${after.verificationStatus}.` : '';
  }
  const medium = effectiveSourceMedium(after);
  const basis =
    medium === 'direct-confirmation'
      ? `by this editor's direct confirmation (${after.sourceAttribution ?? ''})`
      : medium === 'offline'
        ? `from an offline source (${after.sourceAttribution ?? ''})${after.sourceUrl ? `, ${after.sourceUrl}` : ''}`
        : `from an online source (${after.sourceUrl ?? ''})`;
  return ` Verified ${after.verifiedDate ?? ''} ${basis}.`;
}

/** Reader-facing source wording, such as "Offline source: Notice posted in the lodge". Null when nothing is recorded. */
export function publicSourceText(data: SourceFields): string | null {
  const medium = effectiveSourceMedium(data);
  if (medium === 'online') return data.sourceAttribution ?? null;
  return data.sourceAttribution ? `${eventSourceMediumLabels[medium]}: ${data.sourceAttribution}` : eventSourceMediumLabels[medium];
}

export function safeSourceHref(url: string | null | undefined): string | null {
  if (!url || !isHttpOrHttpsUrl(url)) return null;
  return url;
}
