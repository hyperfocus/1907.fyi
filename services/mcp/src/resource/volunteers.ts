import { doc, getDoc, serverTimestamp, Timestamp, type Firestore } from 'firebase/firestore';
import { z } from 'zod';
import { listCalendarEvents } from '../../../../src/lib/events/calendar-store';
import { eventOrigins, eventSourceTypes } from '../../../../src/lib/events/types';
import { electionNotificationBlockReason, looksLikeElectionContent } from '../../../../src/lib/notifications/election-filter';
import { isGroupId } from '../../../../src/lib/organization/operations/types';
import { volunteerKinds } from '../../../../src/lib/schemas';
import { containsPersonalContact } from '../../../../src/lib/volunteers/contact';
import { registrationClosesAtDate } from '../../../../src/lib/volunteers/schedule';
import {
  GENERAL_ROLE_ID,
  GENERAL_ROLE_NAME,
  opportunityRoles,
  serviceScopes,
  volunteerDetailKeys,
  type OpportunityStatus,
  type VolunteerOpportunityDoc,
} from '../../../../src/lib/volunteers/types';
import {
  parseVolunteerOpportunityInput,
  planOpportunityRoles,
  toOpportunityFirestorePayload,
  VolunteerRoleChangeError,
} from '../../../../src/lib/volunteers/validate';
import {
  commitVolunteerMutation,
  listVolunteerOpportunities,
  readVolunteerOpportunity,
  readVolunteerOpportunityPrivate,
} from '../../../../src/lib/volunteers/volunteer-store';
import { SCOPES } from '../config.js';
import { canonicalJson, sha256Hex } from '../shared/crypto.js';
import { MCP_REQUESTS, settleDeniedUpdate, ToolFailure, type ToolContext } from './calendar.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const clock = z.string().regex(/^\d{2}:\d{2}$/);
const idempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,100}$/, 'Use 8–100 letters, digits, dots, colons, underscores or hyphens')
  .describe('A unique key for this change. Reuse the same key when retrying the same change; use a new key for a different change.');

const roleInput = z.object({
  id: z.string().max(40).optional(),
  name: z.string().min(1).max(80),
  description: z.string().max(500).nullable().optional(),
  capacity: z.number().int().min(1).max(500).describe('Volunteers needed for this role, only as stated. Never invent a capacity.'),
});

export const volunteerDraftShape = {
  title: z.string().min(3).max(160).optional(),
  description: z.string().min(8).max(4000).optional(),
  kind: z.enum(volunteerKinds).optional(),
  origin: z.enum(eventOrigins).optional().describe('lodge-official, independent, or member-reported.'),
  startDate: isoDate.optional().describe('Start date as stated. Never invent a date.'),
  endDate: isoDate.nullable().optional(),
  startTime: clock.nullable().optional().describe('Start time in Eastern time, only if stated.'),
  endTime: clock.nullable().optional(),
  location: z.string().max(240).nullable().optional(),
  skills: z.string().max(500).nullable().optional().describe('Skills or experience the source states. Leave empty if none were stated.'),
  volunteersRequested: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe('Total volunteers needed, only as stated. Required unless roles give the capacities.'),
  roles: z.array(roleInput).min(1).max(6).optional().describe('Named roles with the capacity the source states.'),
  serviceScope: z
    .enum(serviceScopes)
    .nullable()
    .optional()
    .describe('lodge for internal lodge work, community for service outside the lodge. Ask when the source does not say.'),
  groupId: z.string().max(80).nullable().optional().describe('Sponsoring committee or group id, only when the source names one.'),
  details: z
    .object(Object.fromEntries(volunteerDetailKeys.map((key) => [key, z.string().max(1000).nullable().optional()])))
    .strict()
    .nullable()
    .optional()
    .describe('Tasks, physical needs, age, supplies, dress and instructions, only as stated. No phone numbers or email addresses.'),
  sourceUrl: z
    .string()
    .url()
    .nullable()
    .optional()
    .describe('Public announcement link. Never a restricted Facebook group link, and never a made-up URL.'),
  sourceType: z.enum(eventSourceTypes).nullable().optional(),
  sourceNote: z
    .string()
    .max(240)
    .nullable()
    .optional()
    .describe('Public description of a member-reported or offline source, such as "Announced at the December lodge meeting".'),
  restrictedSourceUrl: z
    .string()
    .url()
    .nullable()
    .optional()
    .describe('Link from a restricted Facebook group. Stored privately. Never put it in sourceUrl.'),
  restrictedSourceNote: z
    .string()
    .max(240)
    .nullable()
    .optional()
    .describe('Private note about a restricted Facebook group source. An organizer must confirm it before public release.'),
};

export const volunteerSearchShape = {
  from: isoDate.describe('Start of the date range (YYYY-MM-DD).'),
  to: isoDate.describe('End of the date range (YYYY-MM-DD), at most 400 days after from.'),
  query: z.string().max(120).optional(),
  kinds: z.array(z.enum(volunteerKinds)).max(volunteerKinds.length).optional(),
  serviceScope: z.enum(serviceScopes).optional(),
  includeDrafts: z.boolean().optional().describe('Include private drafts. Requires the volunteer draft permission.'),
};

export const volunteerCreateShape = {
  ...volunteerDraftShape,
  title: z.string().min(3).max(160),
  description: z.string().min(8).max(4000),
  kind: z.enum(volunteerKinds),
  origin: z.enum(eventOrigins),
  startDate: isoDate,
  idempotencyKey,
  confirmDistinct: z.boolean().optional(),
};

export const volunteerUpdateShape = {
  opportunityId: z.string().min(1).max(160),
  expectedVersion: z.string().min(1).max(200),
  changes: z.object(volunteerDraftShape).strict(),
  idempotencyKey,
};

export const volunteerReviewShape = {
  opportunityId: z.string().min(1).max(160),
  expectedVersion: z.string().min(1).max(200),
  idempotencyKey,
  note: z.string().max(500).optional(),
};

type DraftInput = z.infer<z.ZodObject<typeof volunteerDraftShape>>;

function requireScope(ctx: ToolContext, scope: string): void {
  if (!ctx.scopes.includes(scope)) {
    throw new ToolFailure('insufficient_scope', `This connection does not include the ${scope} permission.`);
  }
}

function requireWrites(ctx: ToolContext): void {
  requireScope(ctx, SCOPES.volunteerDraft);
  if (!ctx.writesEnabled) {
    throw new ToolFailure('writes_disabled', 'Creating and editing volunteer drafts through ChatGPT is turned off.');
  }
}

export function volunteerReviewUrl(ctx: Pick<ToolContext, 'siteOrigin'>, opportunityId: string): string {
  return `${ctx.siteOrigin}/admin/volunteers/?edit=${encodeURIComponent(opportunityId)}`;
}

export function isRestrictedFacebookSource(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.com' || host.endsWith('.fb.com');
  } catch {
    return false;
  }
}

function isPermissionDenied(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code: string }).code === 'permission-denied');
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isPermissionDenied(error)) {
      throw new ToolFailure(
        'permission_denied',
        '1907.fyi refused this request. The connector may be paused, draft editing may be off, or your role may no longer include volunteer management.',
      );
    }
    throw error;
  }
}

function missing(message: string): never {
  throw new ToolFailure('invalid_input', message);
}

function normalizeTitle(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2);
}

function titlesClose(left: string, right: string): boolean {
  const words = new Set(normalizeTitle(left));
  const other = new Set(normalizeTitle(right));
  if (!words.size || !other.size) return left.trim().toLowerCase() === right.trim().toLowerCase();
  const shared = [...words].filter((word) => other.has(word)).length;
  return shared / Math.min(words.size, other.size) >= 0.6;
}

function spanEnd(item: { startDate: string; endDate?: string | null }): string {
  return item.endDate || item.startDate;
}

export function findVolunteerDuplicates(
  opportunities: VolunteerOpportunityDoc[],
  draft: { title: string; startDate: string },
): VolunteerOpportunityDoc[] {
  return opportunities.filter(
    (item) => item.status !== 'archived' && item.startDate <= draft.startDate && spanEnd(item) >= draft.startDate && titlesClose(item.title, draft.title),
  );
}

function summarize(opportunity: VolunteerOpportunityDoc, version?: string | null) {
  return {
    opportunityId: opportunity.id,
    title: opportunity.title,
    description: opportunity.description,
    kind: opportunity.kind,
    origin: opportunity.origin,
    startDate: opportunity.startDate,
    endDate: opportunity.endDate ?? null,
    timeKnown: opportunity.timeKnown,
    startTime: opportunity.startTime ?? null,
    endTime: opportunity.endTime ?? null,
    location: opportunity.location ?? null,
    skills: opportunity.skills ?? null,
    volunteersRequested: opportunity.volunteersRequested,
    roles: opportunityRoles(opportunity).map((role) => ({
      id: role.id,
      name: role.name,
      description: role.description,
      capacity: role.capacity,
    })),
    serviceScope: opportunity.serviceScope ?? null,
    groupId: opportunity.groupId ?? null,
    details: opportunity.details ?? null,
    status: opportunity.status,
    sourceUrl: opportunity.sourceUrl ?? null,
    sourceType: opportunity.sourceType ?? null,
    verificationStatus: opportunity.verificationStatus,
    version: version ?? null,
  };
}

function electionBlock(input: DraftInput): void {
  const texts = [
    input.title,
    input.description,
    input.location,
    input.skills,
    input.sourceNote,
    input.restrictedSourceNote,
    ...Object.values(input.details ?? {}),
    ...(input.roles ?? []).flatMap((role) => [role.name, role.description]),
  ];
  if (looksLikeElectionContent(...texts)) {
    throw new ToolFailure('election_policy', electionNotificationBlockReason(texts.find(Boolean) ?? '') ?? 'Election material cannot be saved.');
  }
}

function buildOpportunity(input: DraftInput, existing: VolunteerOpportunityDoc | null) {
  if (!existing) {
    if (!input.title) missing('Give the opportunity title as the source states it.');
    if (!input.description) missing('Give the opportunity description as the source states it.');
    if (!input.kind) missing('Give the kind of volunteer work as the source states it.');
    if (!input.origin) missing('Say whether this is lodge-official, independent, or member-reported.');
    if (!input.startDate) missing('Give the start date as the source states it. Do not invent a date.');
    if (input.volunteersRequested == null && !input.roles?.length) {
      missing('Give the number of volunteers needed, or each named role with its capacity. Do not invent a capacity.');
    }
    if (!input.serviceScope) missing('Say whether this is lodge service or community service. Do not guess.');
  }
  if (input.sourceUrl && isRestrictedFacebookSource(input.sourceUrl)) {
    missing('A restricted Facebook group link cannot be a public source. Put it in restrictedSourceUrl instead.');
  }
  if (input.restrictedSourceUrl && !isRestrictedFacebookSource(input.restrictedSourceUrl)) {
    missing('restrictedSourceUrl is only for a restricted Facebook group link.');
  }
  if (input.groupId && !isGroupId(input.groupId)) {
    missing('Choose a listed committee or group id. Do not invent a sponsor.');
  }
  for (const note of [input.sourceNote, input.restrictedSourceNote]) {
    if (note && containsPersonalContact(note)) missing('Do not put an email address or phone number in a source note.');
  }
  electionBlock(input);

  const roles = input.roles ?? (existing ? opportunityRoles(existing).map((role) => ({
    id: role.id,
    name: role.name,
    description: role.description,
    capacity: role.capacity,
  })) : undefined);
  const volunteersRequested =
    input.volunteersRequested ??
    (roles?.length ? roles.reduce((sum, role) => sum + role.capacity, 0) : existing?.volunteersRequested);
  if (volunteersRequested == null) missing('Give the number of volunteers needed. Do not invent a capacity.');

  const startTime = input.startTime !== undefined ? input.startTime : (existing?.startTime ?? null);
  const endTime = input.endTime !== undefined ? input.endTime : (existing?.endTime ?? null);
  const timeKnown = Boolean(startTime);
  const candidate = {
    title: input.title ?? existing!.title,
    description: input.description ?? existing!.description,
    kind: input.kind ?? existing!.kind,
    origin: input.origin ?? existing!.origin,
    startDate: input.startDate ?? existing!.startDate,
    endDate: input.endDate !== undefined ? input.endDate : (existing?.endDate ?? null),
    timeKnown,
    startTime: timeKnown ? startTime : null,
    endTime: timeKnown ? endTime : null,
    location: input.location !== undefined ? input.location : (existing?.location ?? null),
    timezone: 'America/New_York' as const,
    skills: input.skills !== undefined ? input.skills : (existing?.skills ?? null),
    volunteersRequested,
    confirmedCount: existing?.confirmedCount ?? 0,
    status: 'draft' as const,
    cancellationNotice: null,
    contactVisibility: existing?.contactVisibility ?? ('none' as const),
    contactLabel: existing?.contactLabel ?? null,
    demonstration: false as const,
    sourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : (existing?.sourceUrl ?? null),
    sourceType: input.sourceType !== undefined ? input.sourceType : (existing?.sourceType ?? (input.origin === 'member-reported' || existing?.origin === 'member-reported' ? 'member-report' : null)),
    verificationStatus: 'unverified' as const,
    verifiedDate: null,
    relatedCalendarEventId: existing?.relatedCalendarEventId ?? null,
    groupId: input.groupId !== undefined ? input.groupId : (existing?.groupId ?? null),
    serviceScope: input.serviceScope !== undefined ? input.serviceScope : (existing?.serviceScope ?? null),
    details: input.details !== undefined ? input.details : (existing?.details ?? null),
    roles: roles ?? [{ id: GENERAL_ROLE_ID, name: GENERAL_ROLE_NAME, description: null, capacity: volunteersRequested }],
  };
  try {
    return parseVolunteerOpportunityInput(candidate);
  } catch (error) {
    if (error instanceof z.ZodError) missing(error.issues.map((issue) => issue.message).join('; '));
    throw error;
  }
}

function payloadFor(input: ReturnType<typeof parseVolunteerOpportunityInput>, existing: VolunteerOpportunityDoc | null) {
  let roles;
  try {
    roles = planOpportunityRoles(input, existing);
  } catch (error) {
    if (error instanceof VolunteerRoleChangeError) missing(error.message);
    throw error;
  }
  const payload = toOpportunityFirestorePayload(
    input,
    { createdAt: existing?.createdAt ?? serverTimestamp(), updatedAt: serverTimestamp() },
    existing?.confirmedCount ?? 0,
    {
      roles,
      hasRegistrationHistory: existing?.hasRegistrationHistory === true,
      registrationClosesAt: Timestamp.fromDate(
        registrationClosesAtDate({
          startDate: input.startDate,
          endDate: input.endDate ?? null,
          timeKnown: input.timeKnown,
          endTime: input.timeKnown ? (input.endTime ?? null) : null,
          timezone: 'America/New_York',
        }),
      ),
      seriesId: existing?.seriesId ?? null,
    },
  );
  return payload;
}

function createId(memberUid: string, key: string): string {
  return `mcpv-${sha256Hex(`volunteer\n${memberUid}\n${key}`).slice(0, 40)}`;
}

function updateAuditId(memberUid: string, opportunityId: string, key: string): string {
  return `mcpv-${sha256Hex(`volunteer-update\n${memberUid}\n${opportunityId}\n${key}`).slice(0, 40)}`;
}

export async function searchVolunteerOpportunities(ctx: ToolContext, input: z.infer<z.ZodObject<typeof volunteerSearchShape>>) {
  requireScope(ctx, SCOPES.volunteerRead);
  if (input.to < input.from) missing('to must be on or after from.');
  const spanDays = (Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`)) / 86_400_000;
  if (!(spanDays <= 400)) missing('Search at most 400 days at a time.');
  if (input.includeDrafts) requireScope(ctx, SCOPES.volunteerDraft);

  const statuses: OpportunityStatus[] = input.includeDrafts
    ? ['draft', 'open', 'filled', 'cancelled', 'completed']
    : ['open', 'filled', 'cancelled', 'completed'];
  const rows = await guarded(() => listVolunteerOpportunities(ctx.db, statuses));
  const query = input.query?.trim().toLowerCase();
  const matches = rows
    .filter((item) => item.startDate <= input.to && spanEnd(item) >= input.from)
    .filter((item) => !input.kinds?.length || input.kinds.includes(item.kind))
    .filter((item) => !input.serviceScope || item.serviceScope === input.serviceScope)
    .filter((item) => !query || [item.title, item.description, item.location ?? '', item.skills ?? ''].some((text) => text.toLowerCase().includes(query)))
    .filter((item) => !looksLikeElectionContent(item.title, item.description, item.location))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title))
    .slice(0, 100);

  const versions = new Map<string, string>();
  if (ctx.scopes.includes(SCOPES.volunteerDraft)) {
    await guarded(async () => {
      for (const item of matches.filter((row) => row.status === 'draft')) {
        const record = await readVolunteerOpportunityPrivate(ctx.db, item.id);
        if (record) versions.set(item.id, record.lastAuditId);
      }
    });
  }

  return {
    opportunities: matches.map((item) => summarize(item, versions.get(item.id))),
    reviewHint: 'Drafts stay private. A volunteer organizer reviews every draft at /admin/volunteers/ before it is published.',
  };
}

async function calendarClashes(db: Firestore, draft: { title: string; startDate: string }) {
  const events = await listCalendarEvents(db, ['draft', 'published', 'cancelled']);
  return events
    .filter((event) => event.startDate === draft.startDate && titlesClose(event.title, draft.title))
    .map((event) => ({ eventId: event.id, title: event.title, startDate: event.startDate, status: event.status }));
}

export async function createVolunteerDraft(ctx: ToolContext, input: z.infer<z.ZodObject<typeof volunteerCreateShape>>) {
  requireWrites(ctx);
  const opportunityId = createId(ctx.memberUid, input.idempotencyKey);
  const parsed = buildOpportunity(input, null);
  const requestHash = sha256Hex(canonicalJson(parsed));

  const replay = async () => {
    const existing = await getDoc(doc(ctx.db, MCP_REQUESTS, opportunityId));
    if (!existing.exists()) return null;
    if (existing.get('requestHash') !== requestHash) {
      throw new ToolFailure('conflict', 'This idempotencyKey was already used for a different opportunity. Use a new key.');
    }
    const opportunity = await readVolunteerOpportunity(ctx.db, opportunityId);
    const record = await readVolunteerOpportunityPrivate(ctx.db, opportunityId);
    return {
      created: true,
      replayed: true,
      opportunity: opportunity ? summarize(opportunity, record?.lastAuditId) : null,
      reviewUrl: volunteerReviewUrl(ctx, opportunityId),
    };
  };

  return guarded(async () => {
    const previous = await replay();
    if (previous) return previous;

    const visible = await listVolunteerOpportunities(ctx.db, ['draft', 'open', 'filled', 'cancelled', 'completed']);
    const duplicates = findVolunteerDuplicates(visible, parsed);
    let calendar: Awaited<ReturnType<typeof calendarClashes>> = [];
    if (ctx.scopes.includes(SCOPES.read) || ctx.scopes.includes(SCOPES.draft)) {
      calendar = await calendarClashes(ctx.db, parsed);
    }
    if ((duplicates.length || calendar.length) && !input.confirmDistinct) {
      return {
        created: false,
        possibleDuplicates: duplicates.map((item) => summarize(item)),
        possibleCalendarDuplicates: calendar,
        message:
          'Possible duplicates found. Ask whether this is a different opportunity. A published volunteer opportunity already appears on the calendar, so do not also create a calendar event for it.',
      };
    }

    const restrictedUrl = input.restrictedSourceUrl ?? null;
    const restrictedNote = input.restrictedSourceNote?.trim() || input.sourceNote?.trim() || null;
    try {
      await commitVolunteerMutation(ctx.db, {
        opportunityId,
        payload: { ...payloadFor(parsed, null) },
        actorUid: ctx.memberUid,
        action: 'create',
        summary: restrictedUrl
          ? 'Volunteer draft created through ChatGPT. A restricted source is waiting for organizer confirmation.'
          : 'Volunteer draft created through ChatGPT.',
        afterStatus: 'draft',
        restrictedSourceUrl: restrictedUrl,
        restrictedSourceNote: restrictedUrl ? restrictedNote : null,
        sourceNote: restrictedUrl ? null : (input.sourceNote?.trim() || null),
        sourceReleaseConfirmed: false,
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(ctx.db, MCP_REQUESTS, opportunityId), {
            opportunityId,
            memberUid: ctx.memberUid,
            grantId: ctx.grantId,
            requestHash,
            kind: 'volunteer-create',
            createdAt: serverTimestamp(),
          }),
      });
    } catch (error) {
      if (isPermissionDenied(error)) {
        const raced = (await replay()) ?? (await replay());
        if (raced) return raced;
      }
      throw error;
    }
    const saved = await readVolunteerOpportunity(ctx.db, opportunityId);
    return {
      created: true,
      replayed: false,
      opportunity: saved ? summarize(saved, opportunityId) : null,
      reviewUrl: volunteerReviewUrl(ctx, opportunityId),
      message: restrictedUrl
        ? 'Draft saved privately. The restricted Facebook source stays hidden until a volunteer organizer confirms it.'
        : 'Draft saved. It stays private until a volunteer organizer reviews and publishes it.',
    };
  });
}

async function applyVolunteerUpdate(
  ctx: ToolContext,
  input: { opportunityId: string; expectedVersion: string; idempotencyKey: string },
  requestHash: string,
  change: (opportunity: VolunteerOpportunityDoc) => DraftInput,
  action: string,
  summary: string,
  verificationStatus: 'unverified' | 'needs-review' = 'unverified',
) {
  const auditId = updateAuditId(ctx.memberUid, input.opportunityId, input.idempotencyKey);
  const replay = async () => {
    const existing = await getDoc(doc(ctx.db, MCP_REQUESTS, auditId));
    if (!existing.exists()) return null;
    if (existing.get('requestHash') !== requestHash) {
      throw new ToolFailure('conflict', 'This idempotencyKey was already used for a different change. Use a new key.');
    }
    const opportunity = await readVolunteerOpportunity(ctx.db, input.opportunityId);
    const record = await readVolunteerOpportunityPrivate(ctx.db, input.opportunityId);
    return {
      updated: true,
      replayed: true,
      opportunity: opportunity ? summarize(opportunity, record?.lastAuditId) : null,
      reviewUrl: volunteerReviewUrl(ctx, input.opportunityId),
    };
  };

  return guarded(async () => {
    const previous = await replay();
    if (previous) return previous;
    const opportunity = await readVolunteerOpportunity(ctx.db, input.opportunityId);
    const record = await readVolunteerOpportunityPrivate(ctx.db, input.opportunityId);
    if (!opportunity || !record) throw new ToolFailure('not_found', 'No volunteer opportunity with that id is visible to this connection.');
    if (opportunity.status !== 'draft') {
      throw new ToolFailure('not_a_draft', `This opportunity is ${opportunity.status}. ChatGPT can only change drafts.`, {
        reviewUrl: volunteerReviewUrl(ctx, opportunity.id),
      });
    }
    if (record.lastAuditId !== input.expectedVersion) {
      throw new ToolFailure('conflict', 'The draft changed since you last read it. Search again and reapply the change.', {
        currentVersion: record.lastAuditId,
      });
    }
    const changes = change(opportunity);
    const parsed = buildOpportunity(changes, opportunity);
    if (parsed.title !== opportunity.title || parsed.startDate !== opportunity.startDate) {
      const visible = await listVolunteerOpportunities(ctx.db, ['draft', 'open', 'filled', 'cancelled', 'completed']);
      const duplicates = findVolunteerDuplicates(
        visible.filter((item) => item.id !== opportunity.id),
        parsed,
      );
      if (duplicates.length) {
        throw new ToolFailure('conflict', 'That title and date match another opportunity. Keep this draft distinct, or edit the existing opportunity.', {
          possibleDuplicates: duplicates.map((item) => summarize(item)),
        });
      }
    }
    try {
      await commitVolunteerMutation(ctx.db, {
        opportunityId: opportunity.id,
        payload: { ...payloadFor(parsed, opportunity), createdAt: opportunity.createdAt, verificationStatus },
        actorUid: ctx.memberUid,
        action,
        summary,
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: record,
        restrictedSourceUrl: changes.restrictedSourceUrl !== undefined ? changes.restrictedSourceUrl : record.restrictedSourceUrl ?? null,
        restrictedSourceNote:
          changes.restrictedSourceNote !== undefined ? changes.restrictedSourceNote : record.restrictedSourceNote ?? null,
        sourceNote: changes.sourceNote !== undefined ? changes.sourceNote : record.sourceNote ?? null,
        sourceReleaseConfirmed: false,
        auditId,
        channel: { via: 'mcp', previousAuditId: input.expectedVersion },
        extend: (batch) =>
          batch.set(doc(ctx.db, MCP_REQUESTS, auditId), {
            opportunityId: opportunity.id,
            memberUid: ctx.memberUid,
            grantId: ctx.grantId,
            requestHash,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          }),
      });
    } catch (error) {
      if (isPermissionDenied(error)) {
        const settled = await settleDeniedUpdate({
          replay,
          versionChanged: async () => {
            const latest = await readVolunteerOpportunityPrivate(ctx.db, opportunity.id);
            return Boolean(latest && latest.lastAuditId !== input.expectedVersion);
          },
        });
        if (settled.outcome === 'replayed') return settled.value;
        if (settled.outcome === 'conflict') {
          const latest = await readVolunteerOpportunityPrivate(ctx.db, opportunity.id);
          throw new ToolFailure('conflict', 'Someone else changed the draft at the same time. Search again and reapply the change.', {
            currentVersion: latest?.lastAuditId,
          });
        }
      }
      throw error;
    }
    const saved = await readVolunteerOpportunity(ctx.db, opportunity.id);
    return {
      updated: true,
      replayed: false,
      opportunity: saved ? summarize(saved, auditId) : null,
      reviewUrl: volunteerReviewUrl(ctx, opportunity.id),
    };
  });
}

export async function updateVolunteerDraft(ctx: ToolContext, input: z.infer<z.ZodObject<typeof volunteerUpdateShape>>) {
  requireWrites(ctx);
  if (!Object.keys(input.changes).length) missing('No changes were given.');
  return applyVolunteerUpdate(
    ctx,
    input,
    sha256Hex(canonicalJson({ action: 'volunteer-update', ...input })),
    () => input.changes,
    'update',
    `Volunteer draft updated through ChatGPT (${Object.keys(input.changes).sort().join(', ')}).`,
  );
}

export function volunteerReviewChecklist(
  opportunity: VolunteerOpportunityDoc,
  restricted: { restrictedSourceUrl?: string | null; sourceReleaseConfirmed?: boolean },
): string[] {
  const problems: string[] = [];
  if (!opportunity.serviceScope) problems.push('Say whether this is lodge service or community service.');
  if (!opportunity.volunteersRequested) problems.push('Give the number of volunteers needed.');
  if (!opportunity.groupId) problems.push('Name the sponsoring committee or group if the source gives one. An unsponsored draft can still be reviewed.');
  if (restricted.restrictedSourceUrl && restricted.sourceReleaseConfirmed !== true) {
    problems.push('A restricted Facebook source is stored privately. A volunteer organizer must confirm it before public release.');
  }
  if (opportunity.verificationStatus !== 'verified') {
    problems.push('A volunteer organizer confirms the details and marks the opportunity verified before publishing.');
  }
  return problems;
}

export async function requestVolunteerReview(ctx: ToolContext, input: z.infer<z.ZodObject<typeof volunteerReviewShape>>) {
  requireWrites(ctx);
  const blocked = electionNotificationBlockReason(input.note);
  if (blocked) throw new ToolFailure('election_policy', blocked);
  const result = await applyVolunteerUpdate(
    ctx,
    input,
    sha256Hex(canonicalJson({ action: 'volunteer-review', ...input })),
    () => ({}),
    'request-review',
    input.note?.trim()
      ? `Volunteer review requested through ChatGPT. Note: ${input.note.trim().slice(0, 300)}`
      : 'Volunteer review requested through ChatGPT.',
    'needs-review',
  );
  const opportunity = await guarded(() => readVolunteerOpportunity(ctx.db, input.opportunityId));
  const record = await guarded(() => readVolunteerOpportunityPrivate(ctx.db, input.opportunityId));
  return {
    ...result,
    published: false,
    checklist: opportunity ? volunteerReviewChecklist(opportunity, record ?? {}) : [],
    message: 'Review requested. ChatGPT cannot publish. A volunteer organizer opens the review link, checks the details and publishes.',
  };
}
