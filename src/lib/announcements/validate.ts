import { z } from 'astro/zod';
import { isRealCalendarDate } from '../events/validate';
import { isGroupId } from '../organization/operations/types';
import {
  announcementCategories,
  announcementOrigins,
  announcementPublicationStatuses,
  announcementSourceTypes,
  announcementVerificationStatuses,
  type AnnouncementRecord,
} from './types';
import { neverExpiresDate } from './visibility';

const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealCalendarDate, { message: 'Must be a real calendar date' });

const httpUrl = z
  .url()
  .refine((value) => /^https?:\/\//i.test(value), { message: 'Source URL must be http or https' });

const instant = z.iso.datetime({ offset: true });

/**
 * Text is rendered with textContent, so markup can never execute. These patterns are still
 * rejected so stored records stay plain text / Markdown and never carry active content.
 */
const UNSAFE_MARKUP = [
  /<\s*\/?\s*(?:script|iframe|object|embed|style|link|meta|form|svg|math)\b/i,
  /<[a-z][^>]*\son[a-z]+\s*=/i,
  /\b(?:javascript|vbscript)\s*:/i,
  /\bdata\s*:\s*text\/html/i,
];

export function containsUnsafeMarkup(value: string): boolean {
  return UNSAFE_MARKUP.some((pattern) => pattern.test(value));
}

const UNSAFE_MESSAGE = 'Use plain text or Markdown; HTML, scripts, and script links are not allowed';

/**
 * Terms that suggest election content. Announcements must not carry candidate information,
 * campaign materials, nominations, election schedules, open positions, or results.
 * Used for an admin warning + confirmation, not a hard block.
 */
const ELECTION_TERMS: Array<[string, RegExp]> = [
  ['election', /\belections?\b/i],
  ['candidate', /\bcandidates?\b|\bcandidacy\b/i],
  ['nomination', /\bnominat(?:e|ed|es|ing|ion|ions)\b/i],
  ['ballot', /\bballots?\b/i],
  ['campaign', /\bcampaign(?:s|ing)?\b/i],
  ['vote for', /\bvote\s+for\b/i],
  ['running for', /\brunning\s+for\b/i],
  ['open position', /\bopen\s+(?:officer\s+)?positions?\b/i],
];

export function electionContentMatches(...texts: Array<string | null | undefined>): string[] {
  const blob = texts.filter(Boolean).join('\n');
  return ELECTION_TERMS.filter(([, pattern]) => pattern.test(blob)).map(([label]) => label);
}

export function isHttpsUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

export const announcementInputSchema = z
  .object({
    title: z.string().trim().min(3).max(160).refine((value) => !containsUnsafeMarkup(value), { message: UNSAFE_MESSAGE }),
    summary: z
      .string()
      .trim()
      .min(20)
      .max(300)
      .refine((value) => !containsUnsafeMarkup(value), { message: UNSAFE_MESSAGE }),
    body: z
      .string()
      .trim()
      .min(8)
      .max(20_000)
      .refine((value) => !containsUnsafeMarkup(value), { message: UNSAFE_MESSAGE }),
    category: z.enum(announcementCategories),
    origin: z.enum(announcementOrigins),
    status: z.enum(announcementPublicationStatuses),
    pinned: z.boolean(),
    /** ISO instant, or null for “when published” (the adapter uses the server commit time). */
    publishAt: instant.nullable().optional(),
    /** ISO instant, or null for no expiration (the adapter stores the far-future sentinel). */
    expiresAt: instant.nullable().optional(),
    sourceUrl: httpUrl.nullable().optional(),
    sourceType: z.enum(announcementSourceTypes).nullable().optional(),
    verificationStatus: z.enum(announcementVerificationStatuses),
    verifiedDate: calendarDate.nullable().optional(),
    groupId: z.string().refine(isGroupId, { message: 'Choose a listed committee or group' }).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.status === 'published') {
      if (data.verificationStatus !== 'verified') {
        ctx.addIssue({
          code: 'custom',
          message: 'Announcements must be verified before publishing',
          path: ['verificationStatus'],
        });
      }
      if (!data.verifiedDate) {
        ctx.addIssue({ code: 'custom', message: 'verifiedDate required to publish', path: ['verifiedDate'] });
      }
      if (data.origin === 'lodge-official' && !isHttpsUrl(data.sourceUrl)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Official lodge announcements need an https source URL before publication',
          path: ['sourceUrl'],
        });
      }
    } else if (data.verificationStatus === 'verified' && !data.verifiedDate) {
      ctx.addIssue({ code: 'custom', message: 'verifiedDate required when verified', path: ['verifiedDate'] });
    }

    if (data.expiresAt) {
      const expiresMs = Date.parse(data.expiresAt);
      const publishMs = data.publishAt ? Date.parse(data.publishAt) : Number.NaN;
      if (!Number.isNaN(publishMs) && expiresMs <= publishMs) {
        ctx.addIssue({ code: 'custom', message: 'expiresAt must be after publishAt', path: ['expiresAt'] });
      }
    }
  });

export type AnnouncementInput = z.infer<typeof announcementInputSchema>;

export function parseAnnouncementInput(raw: unknown): AnnouncementInput {
  return announcementInputSchema.parse(raw);
}

export function resolveExpiresAtInput(expiresAt: string | null | undefined): Date {
  if (!expiresAt) return neverExpiresDate();
  return new Date(expiresAt);
}

/** Explicit publish instant, or null when the server commit time should be used. */
export function resolvePublishAtInput(publishAt: string | null | undefined): Date | null {
  if (!publishAt) return null;
  return new Date(publishAt);
}

/**
 * Write-time schedule check against the client clock. Rules repeat `expiresAt > publishAt`
 * against the server time when publishAt is the commit time.
 */
export function scheduleWindowError(
  publishAt: Date | null,
  expiresAt: Date,
  nowMs = Date.now(),
): string | null {
  const effectivePublish = publishAt ? publishAt.getTime() : nowMs;
  if (expiresAt.getTime() <= effectivePublish) {
    return publishAt
      ? 'The expiration must be after the publish time.'
      : 'The expiration is already in the past. Choose a later expiration or clear it.';
  }
  return null;
}

/** Public Firestore payload — no administrative UIDs. */
export function toAnnouncementFirestorePayload(
  input: AnnouncementInput,
  timestamps: { createdAt: unknown; updatedAt: unknown },
  schedule: { publishAt: unknown; expiresAt: unknown },
): Omit<AnnouncementRecord, 'createdAt' | 'updatedAt' | 'publishAt' | 'expiresAt'> & {
  createdAt: unknown;
  updatedAt: unknown;
  publishAt: unknown;
  expiresAt: unknown;
} {
  return {
    title: input.title.trim(),
    summary: input.summary.trim(),
    body: input.body.trim(),
    category: input.category,
    origin: input.origin,
    status: input.status,
    pinned: input.pinned,
    publishAt: schedule.publishAt,
    expiresAt: schedule.expiresAt,
    sourceUrl: input.sourceUrl?.trim() ? input.sourceUrl.trim() : null,
    sourceType: input.sourceType ?? null,
    verificationStatus: input.verificationStatus,
    verifiedDate: input.verifiedDate ?? null,
    groupId: input.groupId ?? null,
    createdAt: timestamps.createdAt,
    updatedAt: timestamps.updatedAt,
  };
}
