import { z } from 'astro/zod';
import { contactVisibilities, volunteerKinds } from '../schemas';
import { eventOrigins, eventSourceTypes, eventVerificationStatuses } from '../events/types';
import { isHttpOrHttpsUrl, isRealCalendarDate } from '../events/validate';
import { containsPersonalContact, publicContactLabelForVisibility } from './contact';
import { registrationClosesAtDate } from './schedule';
import {
  VOLUNTEER_TIMEZONE,
  opportunityStatuses,
  type OpportunityStatus,
  type VolunteerOpportunityRecord,
} from './types';

const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealCalendarDate, { message: 'Must be a real calendar date' });

const clockTime = z.string().regex(/^\d{2}:\d{2}$/);

const httpUrl = z
  .url()
  .refine((value) => /^https?:\/\//i.test(value), { message: 'Source URL must be http or https' });

export const MANAGER_TRANSITIONS: Record<OpportunityStatus, readonly OpportunityStatus[]> = {
  draft: ['draft', 'open', 'cancelled', 'archived'],
  open: ['open', 'filled', 'cancelled', 'completed', 'archived'],
  filled: ['filled', 'open', 'cancelled', 'completed', 'archived'],
  cancelled: ['cancelled', 'archived', 'open'],
  completed: ['completed', 'archived'],
  archived: ['archived'],
};

export function canTransitionOpportunity(
  from: OpportunityStatus,
  to: OpportunityStatus,
  options: { confirmedCount: number; volunteersRequested: number },
): boolean {
  if (!MANAGER_TRANSITIONS[from].includes(to)) return false;
  if (to === 'filled' && options.confirmedCount < options.volunteersRequested) return false;
  if (to === 'open' && options.confirmedCount >= options.volunteersRequested && options.volunteersRequested > 0) {
    return false;
  }
  return true;
}

export function deriveCapacityStatus(
  status: OpportunityStatus,
  confirmedCount: number,
  volunteersRequested: number,
): OpportunityStatus {
  if (status === 'open' && confirmedCount >= volunteersRequested && volunteersRequested > 0) return 'filled';
  if (status === 'filled' && confirmedCount < volunteersRequested) return 'open';
  return status;
}

export const volunteerOpportunityInputSchema = z
  .object({
    title: z.string().min(3).max(160),
    description: z.string().min(8).max(4000),
    kind: z.enum(volunteerKinds),
    origin: z.enum(eventOrigins),
    startDate: calendarDate,
    endDate: calendarDate.nullable().optional(),
    timeKnown: z.boolean(),
    startTime: clockTime.nullable().optional(),
    endTime: clockTime.nullable().optional(),
    location: z.string().max(240).nullable().optional(),
    timezone: z.literal(VOLUNTEER_TIMEZONE),
    skills: z.string().max(500).nullable().optional(),
    volunteersRequested: z.number().int().min(1).max(500),
    /** Managers may not lower this below existing confirmed registrations; enforced in adapter. */
    confirmedCount: z.number().int().min(0).max(500).optional(),
    status: z.enum(opportunityStatuses),
    cancellationNotice: z.string().max(1000).nullable().optional(),
    contactVisibility: z.enum(contactVisibilities),
    contactLabel: z.string().max(120).nullable().optional(),
    demonstration: z.literal(false),
    sourceUrl: httpUrl.nullable().optional(),
    sourceType: z.enum(eventSourceTypes).nullable().optional(),
    verificationStatus: z.enum(eventVerificationStatuses),
    verifiedDate: calendarDate.nullable().optional(),
    relatedCalendarEventId: z.string().min(1).max(128).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.timeKnown) {
      if (!data.startTime) {
        ctx.addIssue({ code: 'custom', message: 'startTime is required when timeKnown is true', path: ['startTime'] });
      }
      if (
        data.startTime &&
        data.endTime &&
        data.startTime > data.endTime &&
        (!data.endDate || data.endDate === data.startDate)
      ) {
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

    if (data.contactVisibility === 'public' && !data.contactLabel?.trim()) {
      ctx.addIssue({
        code: 'custom',
        message: 'A public contact label is required when contact is public',
        path: ['contactLabel'],
      });
    }
    if (data.contactVisibility === 'organizers-only' && !data.contactLabel?.trim()) {
      ctx.addIssue({
        code: 'custom',
        message: 'An organizer contact label is required when contact is organizers-only',
        path: ['contactLabel'],
      });
    }
    if (data.contactLabel && containsPersonalContact(data.contactLabel)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Do not put an email address or phone number in the contact label',
        path: ['contactLabel'],
      });
    }

    if (data.status === 'cancelled' && (!data.cancellationNotice || data.cancellationNotice.trim().length < 8)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Cancellation notice is required (at least 8 characters)',
        path: ['cancellationNotice'],
      });
    }

    if (data.origin === 'lodge-official' && (data.status === 'open' || data.status === 'filled')) {
      if (!data.sourceUrl || !isHttpOrHttpsUrl(data.sourceUrl)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Lodge-official open opportunities need a source URL',
          path: ['sourceUrl'],
        });
      }
      if (data.verificationStatus !== 'verified' || !data.verifiedDate) {
        ctx.addIssue({
          code: 'custom',
          message: 'Lodge-official open opportunities must be verified',
          path: ['verificationStatus'],
        });
      }
    }

    if (data.verificationStatus === 'verified' && !data.verifiedDate) {
      ctx.addIssue({
        code: 'custom',
        message: 'verifiedDate is required when verificationStatus is verified',
        path: ['verifiedDate'],
      });
    }

    if (data.status === 'filled' && (data.confirmedCount ?? 0) < data.volunteersRequested) {
      ctx.addIssue({
        code: 'custom',
        message: 'Filled status requires confirmedCount to meet volunteersRequested',
        path: ['status'],
      });
    }
  });

export type VolunteerOpportunityInput = z.infer<typeof volunteerOpportunityInputSchema>;

export function parseVolunteerOpportunityInput(raw: unknown): VolunteerOpportunityInput {
  return volunteerOpportunityInputSchema.parse(raw);
}

export function toOpportunityFirestorePayload(
  input: VolunteerOpportunityInput,
  timestamps: { createdAt: unknown; updatedAt: unknown },
  confirmedCount: number,
  options: { hasRegistrationHistory?: boolean; registrationClosesAt?: unknown } = {},
): Omit<VolunteerOpportunityRecord, 'createdAt' | 'updatedAt' | 'registrationClosesAt'> & {
  createdAt: unknown;
  updatedAt: unknown;
  registrationClosesAt: unknown;
  hasRegistrationHistory: boolean;
} {
  const status = deriveCapacityStatus(input.status, confirmedCount, input.volunteersRequested);
  const schedule = {
    startDate: input.startDate,
    endDate: input.endDate ?? null,
    timeKnown: input.timeKnown,
    endTime: input.timeKnown ? (input.endTime ?? null) : null,
    timezone: VOLUNTEER_TIMEZONE,
  };
  return {
    title: input.title.trim(),
    description: input.description.trim(),
    kind: input.kind,
    origin: input.origin,
    startDate: input.startDate,
    endDate: input.endDate ?? null,
    timeKnown: input.timeKnown,
    startTime: input.timeKnown ? (input.startTime ?? null) : null,
    endTime: input.timeKnown ? (input.endTime ?? null) : null,
    location: input.location?.trim() || null,
    timezone: VOLUNTEER_TIMEZONE,
    skills: input.skills?.trim() || null,
    volunteersRequested: input.volunteersRequested,
    confirmedCount,
    status,
    cancellationNotice: status === 'cancelled' ? (input.cancellationNotice?.trim() ?? null) : null,
    contactVisibility: input.contactVisibility,
    contactLabel: publicContactLabelForVisibility(input.contactVisibility, input.contactLabel),
    demonstration: false,
    sourceUrl: input.sourceUrl ?? null,
    sourceType: input.sourceType ?? null,
    verificationStatus: input.verificationStatus,
    verifiedDate: input.verifiedDate ?? null,
    relatedCalendarEventId: input.relatedCalendarEventId ?? null,
    registrationClosesAt: options.registrationClosesAt ?? registrationClosesAtDate(schedule),
    hasRegistrationHistory: options.hasRegistrationHistory ?? false,
    createdAt: timestamps.createdAt,
    updatedAt: timestamps.updatedAt,
  };
}

export function safeSourceHref(url?: string | null): string | null {
  if (!url || !isHttpOrHttpsUrl(url)) return null;
  return url;
}
