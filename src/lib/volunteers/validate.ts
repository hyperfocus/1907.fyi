import { z } from 'astro/zod';
import { contactVisibilities, volunteerKinds } from '../schemas';
import { eventOrigins, eventSourceTypes, eventVerificationStatuses } from '../events/types';
import { isHttpOrHttpsUrl, isRealCalendarDate } from '../events/validate';
import { isGroupId } from '../organization/operations/types';
import { containsPersonalContact, publicContactLabelForVisibility } from './contact';
import { registrationClosesAtDate } from './schedule';
import {
  GENERAL_ROLE_ID,
  GENERAL_ROLE_NAME,
  MAX_VOLUNTEER_ROLE_ID_LENGTH,
  MAX_VOLUNTEER_ROLES,
  VOLUNTEER_ROLE_ID_PATTERN,
  VOLUNTEER_TIMEZONE,
  isVolunteerRoleId,
  opportunityRoles,
  opportunityStatuses,
  type RoleCountsSource,
  serviceScopes,
  volunteerDetailKeys,
  type OpportunityStatus,
  type VolunteerOpportunityDetails,
  type VolunteerOpportunityRecord,
  type VolunteerRoleRecord,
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

const detailText = z.string().max(1000).nullable().optional();

export const volunteerRoleInputSchema = z.object({
  /** Present for a role that already exists; a new role gets an id when it is saved. */
  id: z.string().max(MAX_VOLUNTEER_ROLE_ID_LENGTH).regex(VOLUNTEER_ROLE_ID_PATTERN).optional(),
  name: z.string().trim().min(1, 'Give the role a name').max(80),
  description: z.string().max(500).nullable().optional(),
  capacity: z.number().int().min(1, 'Each role needs at least 1 volunteer').max(500),
});
export type VolunteerRoleInput = z.infer<typeof volunteerRoleInputSchema>;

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
    groupId: z
      .string()
      .refine(isGroupId, { message: 'Choose a listed committee or group' })
      .nullable()
      .optional(),
    serviceScope: z.enum(serviceScopes).nullable().optional(),
    details: z
      .object(Object.fromEntries(volunteerDetailKeys.map((key) => [key, detailText])) as Record<
        (typeof volunteerDetailKeys)[number],
        typeof detailText
      >)
      .strict()
      .nullable()
      .optional(),
    /** Omitted: one general role covering `volunteersRequested`. */
    roles: z.array(volunteerRoleInputSchema).min(1).max(MAX_VOLUNTEER_ROLES).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.roles) {
      const total = data.roles.reduce((sum, role) => sum + role.capacity, 0);
      if (total !== data.volunteersRequested) {
        ctx.addIssue({
          code: 'custom',
          message: 'Volunteers needed must equal the total of the roles',
          path: ['volunteersRequested'],
        });
      }
      const names = new Set<string>();
      const ids = new Set<string>();
      data.roles.forEach((role, index) => {
        const name = role.name.trim().toLowerCase();
        if (names.has(name)) {
          ctx.addIssue({ code: 'custom', message: 'Each role needs a different name', path: ['roles', index, 'name'] });
        }
        names.add(name);
        if (role.id) {
          if (ids.has(role.id)) {
            ctx.addIssue({ code: 'custom', message: 'Duplicate role', path: ['roles', index, 'id'] });
          }
          ids.add(role.id);
        }
        if (role.description && containsPersonalContact(role.description)) {
          ctx.addIssue({
            code: 'custom',
            message: 'Do not put an email address or phone number in a role description',
            path: ['roles', index, 'description'],
          });
        }
      });
    }
    for (const key of volunteerDetailKeys) {
      const value = data.details?.[key];
      if (value && containsPersonalContact(value)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Do not put an email address or phone number here. Use the contact label or ask at the lodge.',
          path: ['details', key],
        });
      }
    }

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

/** Thrown when a change would drop or overfill a role members already signed up for. */
export class VolunteerRoleChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VolunteerRoleChangeError';
  }
}

/** A new role's id: its name as lowercase words joined by hyphens, made unique with a short suffix. */
export function roleIdFromName(name: string, taken: Set<string>, random: () => string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30)
      .replace(/-+$/g, '') || 'role';
  let id = base;
  for (let attempt = 1; taken.has(id); attempt += 1) {
    const suffix = random().toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || String(attempt);
    id = `${base}-${suffix}`;
  }
  return id;
}

export interface PlannedRoles {
  roles: Record<string, VolunteerRoleRecord>;
  /** Carried over unchanged; a record saved before roles counts its volunteers in the general role. */
  roleConfirmed: Record<string, number>;
}

/**
 * The roles to store for a save. Confirmed counts always come from `existing` (the record as it is
 * now), never from the form. A role with confirmed volunteers cannot be removed or given a capacity
 * below its confirmed count; nothing members committed to is ever dropped. Without role input, the
 * opportunity keeps one role (the general role, or its only role) sized to `volunteersRequested`.
 */
export function planOpportunityRoles(
  input: Pick<VolunteerOpportunityInput, 'roles' | 'volunteersRequested'>,
  existing: RoleCountsSource | null,
  random: () => string = () => Math.random().toString(36).slice(2, 6),
): PlannedRoles {
  const current = existing ? opportunityRoles(existing) : [];
  const currentById = new Map(current.map((role) => [role.id, role]));
  let requested = input.roles;
  if (!requested) {
    if (current.length > 1) {
      throw new VolunteerRoleChangeError('This opportunity has several roles. Edit each role’s capacity instead.');
    }
    const only = current[0];
    requested = [
      {
        id: only?.id ?? GENERAL_ROLE_ID,
        name: only?.name ?? GENERAL_ROLE_NAME,
        description: only?.description ?? null,
        capacity: input.volunteersRequested,
      },
    ];
  }

  const taken = new Set<string>([...current.map((role) => role.id), ...requested.flatMap((role) => (role.id ? [role.id] : []))]);
  const roles: Record<string, VolunteerRoleRecord> = {};
  requested.forEach((role, order) => {
    if (role.id !== undefined && !isVolunteerRoleId(role.id)) {
      throw new VolunteerRoleChangeError('A role is not valid. Reload the opportunity and try again.');
    }
    if (role.id && !currentById.has(role.id) && existing) {
      throw new VolunteerRoleChangeError('A role changed since you opened this opportunity. Reload it and try again.');
    }
    const id = role.id ?? roleIdFromName(role.name, taken, random);
    taken.add(id);
    const confirmed = currentById.get(id)?.confirmed ?? 0;
    const name = role.name.trim();
    if (role.capacity < confirmed) {
      throw new VolunteerRoleChangeError(
        `“${name}” already has ${confirmed} confirmed volunteer${confirmed === 1 ? '' : 's'}. Its number needed cannot be lower than that.`,
      );
    }
    roles[id] = { name, description: role.description?.trim() || null, capacity: role.capacity, order };
  });
  const roleConfirmed: Record<string, number> = {};
  for (const role of current) {
    if (role.confirmed < 1) continue;
    if (!roles[role.id]) {
      throw new VolunteerRoleChangeError(
        `“${role.name}” has ${role.confirmed} confirmed volunteer${role.confirmed === 1 ? '' : 's'} and cannot be removed. Rename it or change its number needed instead.`,
      );
    }
    roleConfirmed[role.id] = role.confirmed;
  }
  return { roles, roleConfirmed };
}

/** Trimmed details; null when nothing was entered. */
export function normalizeVolunteerDetails(details: VolunteerOpportunityDetails | null | undefined): VolunteerOpportunityDetails | null {
  if (!details) return null;
  const out: VolunteerOpportunityDetails = {};
  for (const key of volunteerDetailKeys) {
    const value = details[key]?.trim();
    if (value) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function toOpportunityFirestorePayload(
  input: VolunteerOpportunityInput,
  timestamps: { createdAt: unknown; updatedAt: unknown },
  confirmedCount: number,
  options: {
    hasRegistrationHistory?: boolean;
    registrationClosesAt?: unknown;
    roles?: PlannedRoles;
    /** Recurring schedule this date belongs to; set at creation and never changed. */
    seriesId?: string | null;
  } = {},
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
    groupId: input.groupId ?? null,
    serviceScope: input.serviceScope ?? null,
    details: normalizeVolunteerDetails(input.details),
    ...(options.roles ? { roles: options.roles.roles, roleConfirmed: options.roles.roleConfirmed } : {}),
    ...(options.seriesId ? { seriesId: options.seriesId } : {}),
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
