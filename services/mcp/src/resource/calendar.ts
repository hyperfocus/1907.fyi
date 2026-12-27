import { doc, getDoc, serverTimestamp, type Firestore } from 'firebase/firestore';
import { z } from 'zod';
import { expandRecurrence } from '../../../../src/lib/events/recurrence';
import {
  commitCalendarMutation,
  listCalendarEvents,
  readCalendarEvent,
  readCalendarEventPrivate,
} from '../../../../src/lib/events/calendar-store';
import { eventCategories } from '../../../../src/lib/events/categories';
import { eventDetailHref } from '../../../../src/lib/events/occurrences';
import {
  EVENT_TIMEZONE,
  eventOrigins,
  eventSourceTypes,
  firestoreRepeatIntervals,
  SOURCE_ATTRIBUTION_MAX,
  type CalendarEventDoc,
  type EventPublicationStatus,
  type EventSourceMedium,
} from '../../../../src/lib/events/types';
import {
  calendarEventInputSchema,
  hasSourceAttribution,
  toFirestorePayload,
  type CalendarEventInput,
} from '../../../../src/lib/events/validate';
import { electionNotificationBlockReason, looksLikeElectionContent } from '../../../../src/lib/notifications/election-filter';
import { SCOPES } from '../config.js';
import { canonicalJson, sha256Hex } from '../shared/crypto.js';

export const MCP_REQUESTS = 'mcpRequests';

export class ToolFailure extends Error {
  constructor(
    readonly code:
      | 'invalid_input'
      | 'insufficient_scope'
      | 'writes_disabled'
      | 'not_found'
      | 'not_a_draft'
      | 'conflict'
      | 'election_policy'
      | 'permission_denied',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface ToolContext {
  db: Firestore;
  memberUid: string;
  grantId: string;
  scopes: string[];
  siteOrigin: string;
  writesEnabled: boolean;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const clock = z.string().regex(/^\d{2}:\d{2}$/, 'Use 24-hour HH:MM');
const idempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,100}$/, 'Use 8–100 letters, digits, dots, colons, underscores or hyphens')
  .describe('A unique key for this change. Reuse the same key when retrying the same change; use a new key for a different change.');

/** Fields ChatGPT may set on a draft. Status, verification dates and cancellation stay with the website editor. */
export const draftFieldShape = {
  title: z.string().min(3).max(160).describe('Event title as the organizer wrote it.'),
  description: z.string().min(8).max(4000).describe('What the event is, from the source. Do not embellish.'),
  category: z
    .enum(eventCategories)
    .describe('official, social, volunteer, committee, or other for an event that fits none of those.'),
  origin: z
    .enum(eventOrigins)
    .describe('lodge-official only for information from the lodge itself; member-reported for something a member passed on; otherwise independent.'),
  startDate: isoDate.describe('First date, exactly as stated by the source. Never guess.'),
  endDate: isoDate.nullable().optional().describe('Last date of a multi-day event, if stated.'),
  startTime: clock.nullable().optional().describe('Start time in Eastern time, only if stated. Leave empty when the time is unknown.'),
  endTime: clock.nullable().optional().describe('End time, only if stated.'),
  location: z.string().max(240).nullable().optional().describe('Location as stated. Leave empty if unknown.'),
  repeats: z
    .enum(firestoreRepeatIntervals)
    .describe('none for a one-time event. weekly, monthly or monthly-weekday only when the source states the schedule.'),
  repeatUntil: isoDate.nullable().optional().describe('Required for a repeating event: the last date the source gives. Never invent one.'),
  weekday: z.number().int().min(0).max(6).nullable().optional().describe('monthly-weekday only: 0 = Sunday … 6 = Saturday.'),
  ordinalWeek: z
    .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(-1)])
    .nullable()
    .optional()
    .describe('monthly-weekday only: 1–4 for first–fourth, -1 for last.'),
  exceptionDates: z.array(isoDate).max(100).optional().describe('Dates a repeating event is skipped, if stated.'),
  sourceUrl: z
    .string()
    .url()
    .nullable()
    .optional()
    .describe('Link to the source (http or https), when it is online. Leave empty for an offline source; never make one up.'),
  sourceType: z.enum(eventSourceTypes).nullable().optional().describe('Where the information came from.'),
  sourceMedium: z
    .enum(['online', 'offline'])
    .nullable()
    .optional()
    .describe('online when the source is a web page or online document; offline for a posted notice, printed bulletin, flyer or meeting announcement.'),
  sourceAttribution: z
    .string()
    .max(SOURCE_ATTRIBUTION_MAX)
    .nullable()
    .optional()
    .describe('Short public description of the source as the member stated it, such as "Flyer posted in the lodge, December 2026". Name a document or role, never an email address or phone number.'),
  verificationStatus: z
    .enum(['unverified', 'needs-review'])
    .optional()
    .describe('ChatGPT cannot mark an event verified. A website editor verifies before publishing.'),
};

export const searchInputShape = {
  from: isoDate.describe('Start of the date range (YYYY-MM-DD).'),
  to: isoDate.describe('End of the date range (YYYY-MM-DD), at most 400 days after from.'),
  query: z.string().max(120).optional().describe('Words to look for in the title, description or location.'),
  categories: z.array(z.enum(eventCategories)).max(eventCategories.length).optional(),
  includeDrafts: z.boolean().optional().describe('Include unpublished drafts. Requires the draft permission.'),
};

export const createInputShape = {
  ...draftFieldShape,
  idempotencyKey,
  confirmDistinct: z
    .boolean()
    .optional()
    .describe('Set true only after the member confirms this is not one of the possible duplicates already reported.'),
};

const draftChangesSchema = z.object(draftFieldShape).partial().strict();

export const updateInputShape = {
  eventId: z.string().min(1).max(120),
  expectedVersion: z.string().min(1).max(200).describe('The version returned by search_calendar or the last create/update. Prevents overwriting newer edits.'),
  changes: draftChangesSchema.describe('Only the fields to change. Omitted fields keep their current values; null clears an optional field.'),
  idempotencyKey,
};

export const publicationInputShape = {
  eventId: z.string().min(1).max(120),
  expectedVersion: z.string().min(1).max(200),
  idempotencyKey,
  note: z.string().max(500).optional().describe('Optional note for the reviewer, such as what still needs checking.'),
};

/** A draft as stored. Its medium may be an editor's direct confirmation, which ChatGPT carries forward but never sets. */
type DraftFields = Omit<z.infer<z.ZodObject<typeof draftFieldShape>>, 'sourceMedium'> & {
  sourceMedium?: EventSourceMedium | null;
};

function requireScope(ctx: ToolContext, scope: string): void {
  if (!ctx.scopes.includes(scope)) {
    throw new ToolFailure('insufficient_scope', `This connection does not include the ${scope} permission.`);
  }
}

function requireWrites(ctx: ToolContext): void {
  requireScope(ctx, SCOPES.draft);
  if (!ctx.writesEnabled) throw new ToolFailure('writes_disabled', 'Creating and editing drafts through ChatGPT is turned off.');
}

export function reviewUrl(ctx: Pick<ToolContext, 'siteOrigin'>, eventId: string): string {
  return `${ctx.siteOrigin}/admin/calendar/?edit=${encodeURIComponent(eventId)}`;
}

function isPermissionDenied(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code: string }).code === 'permission-denied');
}

export type DeniedUpdateSettlement<T> =
  | { outcome: 'replayed'; value: T }
  | { outcome: 'conflict' }
  | { outcome: 'denied' };

/**
 * A denied edit may be a concurrent request that already committed. The idempotency record and the
 * new version are written in one batch, but the two reads are not one snapshot: the record can still
 * be missing when the version has already moved. Read the record again after the version moves, and
 * once more if the version has not moved yet, before treating the denial as a conflict or a refusal.
 */
export async function settleDeniedUpdate<T>(options: {
  replay: () => Promise<T | null>;
  versionChanged: () => Promise<boolean>;
}): Promise<DeniedUpdateSettlement<T>> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const replayed = await options.replay();
    if (replayed) return { outcome: 'replayed', value: replayed };
    if (await options.versionChanged()) {
      const settled = await options.replay();
      return settled ? { outcome: 'replayed', value: settled } : { outcome: 'conflict' };
    }
  }
  return { outcome: 'denied' };
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isPermissionDenied(error)) {
      throw new ToolFailure(
        'permission_denied',
        '1907.fyi refused this request. The connector may be paused, draft editing may be off, or your role may no longer include calendar management.',
      );
    }
    throw error;
  }
}

/** Builds and checks a full draft with the website's own validator. Status is always draft. */
export function buildDraft(fields: DraftFields): CalendarEventInput {
  const candidate = {
    title: fields.title,
    description: fields.description,
    category: fields.category,
    origin: fields.origin,
    startDate: fields.startDate,
    endDate: fields.endDate ?? null,
    timeKnown: Boolean(fields.startTime),
    startTime: fields.startTime ?? null,
    endTime: fields.endTime ?? null,
    location: fields.location ?? null,
    timezone: EVENT_TIMEZONE,
    repeats: fields.repeats,
    repeatUntil: fields.repeatUntil ?? null,
    weekday: fields.weekday ?? null,
    ordinalWeek: fields.ordinalWeek ?? null,
    exceptionDates: fields.exceptionDates ?? [],
    status: 'draft' as const,
    cancellationNotice: null,
    demonstration: false as const,
    sourceUrl: fields.sourceUrl ?? null,
    sourceType: fields.sourceType ?? null,
    sourceMedium: fields.sourceMedium ?? null,
    sourceAttribution: fields.sourceAttribution ?? null,
    verificationStatus: fields.verificationStatus ?? 'unverified',
    verifiedDate: null,
    groupId: null,
  };
  if (!candidate.startTime && candidate.endTime) {
    throw new ToolFailure('invalid_input', 'An end time needs a stated start time. Leave both empty if the time is unknown.');
  }
  const parsed = calendarEventInputSchema.safeParse(candidate);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'event'}: ${issue.message}`);
    throw new ToolFailure('invalid_input', `The draft is incomplete or inconsistent: ${problems.join('; ')}`, { problems });
  }
  const blocked = electionNotificationBlockReason(
    candidate.title,
    candidate.description,
    candidate.location,
    candidate.sourceUrl,
    candidate.sourceAttribution,
  );
  if (blocked) throw new ToolFailure('election_policy', blocked);
  return parsed.data;
}

function fieldsFromEvent(event: CalendarEventDoc): DraftFields {
  return {
    title: event.title,
    description: event.description,
    category: event.category,
    origin: event.origin,
    startDate: event.startDate,
    endDate: event.endDate ?? null,
    startTime: event.timeKnown ? (event.startTime ?? null) : null,
    endTime: event.timeKnown ? (event.endTime ?? null) : null,
    location: event.location ?? null,
    repeats: event.repeats,
    repeatUntil: event.repeatUntil ?? null,
    weekday: event.weekday ?? null,
    ordinalWeek: event.ordinalWeek ?? null,
    exceptionDates: event.exceptionDates ?? [],
    sourceUrl: event.sourceUrl ?? null,
    sourceType: event.sourceType ?? null,
    sourceMedium: event.sourceMedium ?? null,
    sourceAttribution: event.sourceAttribution ?? null,
    verificationStatus: event.verificationStatus === 'needs-review' ? 'needs-review' : 'unverified',
  };
}

/** Search can cover 400 days, and a long-running series must still expand past the website's 52-date display cap. */
export const SEARCH_EXPANSION_LIMIT = 2000;

function eventSpanEnd(event: CalendarEventDoc): string {
  return event.repeats !== 'none' && event.repeatUntil ? event.repeatUntil : (event.endDate ?? event.startDate);
}

/** Occurrence start dates using America/New_York calendar days, exceptions, and the stored recurrence rule. */
export function occurrenceDates(event: CalendarEventDoc): string[] {
  return expandRecurrence({
    startDate: event.startDate,
    repeats: event.repeats,
    repeatUntil: event.repeatUntil,
    weekday: event.weekday,
    ordinalWeek: event.ordinalWeek,
    exceptionDates: event.exceptionDates ?? [],
    limit: SEARCH_EXPANSION_LIMIT,
  });
}

function occurrenceSpanEnd(event: CalendarEventDoc, occurrenceStart: string): string {
  if (event.repeats !== 'none') return occurrenceStart;
  return event.endDate && event.endDate > occurrenceStart ? event.endDate : occurrenceStart;
}

/** True when an occurrence start, or a one-time multi-day span, overlaps the inclusive range. */
export function occurrenceOverlapsRange(event: CalendarEventDoc, occurrenceStart: string, from: string, to: string): boolean {
  return occurrenceStart <= to && occurrenceSpanEnd(event, occurrenceStart) >= from;
}

/** Occurrence starts that actually fall in the requested inclusive range. */
export function occurrencesInRange(event: CalendarEventDoc, from: string, to: string): string[] {
  return occurrenceDates(event).filter((date) => occurrenceOverlapsRange(event, date, from, to));
}

export function eventOccursInRange(event: CalendarEventDoc, from: string, to: string): boolean {
  if (event.startDate > to || eventSpanEnd(event) < from) return false;
  return occurrencesInRange(event, from, to).length > 0;
}

/** Review links are useful only for drafts the connection is allowed to edit. */
export function searchReviewUrl(ctx: Pick<ToolContext, 'siteOrigin' | 'scopes'>, event: CalendarEventDoc): string | null {
  if (!ctx.scopes.includes(SCOPES.draft) || event.status !== 'draft') return null;
  return reviewUrl(ctx, event.id);
}

function summarize(ctx: ToolContext, event: CalendarEventDoc, extra: { version?: string; from?: string; to?: string } = {}) {
  const dates = occurrenceDates(event);
  const inRange = extra.from && extra.to
    ? occurrencesInRange(event, extra.from, extra.to)
    : dates.filter((date) => (!extra.from || date >= extra.from) && (!extra.to || date <= extra.to));
  const isPublic = event.status === 'published' || event.status === 'cancelled';
  return {
    id: event.id,
    title: event.title,
    status: event.status,
    category: event.category,
    origin: event.origin,
    description: event.description,
    startDate: event.startDate,
    endDate: event.endDate ?? null,
    timeKnown: event.timeKnown,
    startTime: event.timeKnown ? (event.startTime ?? null) : null,
    endTime: event.timeKnown ? (event.endTime ?? null) : null,
    location: event.location ?? null,
    repeats: event.repeats,
    repeatUntil: event.repeatUntil ?? null,
    weekday: event.weekday ?? null,
    ordinalWeek: event.ordinalWeek ?? null,
    exceptionDates: event.exceptionDates ?? [],
    verificationStatus: event.verificationStatus,
    sourceUrl: event.sourceUrl ?? null,
    sourceType: event.sourceType ?? null,
    sourceMedium: event.sourceMedium ?? null,
    sourceAttribution: event.sourceAttribution ?? null,
    cancellationNotice: event.status === 'cancelled' ? (event.cancellationNotice ?? null) : null,
    occurrences: inRange,
    occurrencesTruncated: event.repeats !== 'none' && dates.length >= SEARCH_EXPANSION_LIMIT && (dates.at(-1) ?? '') < (extra.to ?? eventSpanEnd(event)),
    version: extra.version ?? null,
    editableByChatGPT: event.status === 'draft',
    publicUrl: isPublic ? `${ctx.siteOrigin}${eventDetailHref(event.id)}` : null,
    reviewUrl: searchReviewUrl(ctx, event),
  };
}

function normalizeTitle(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((word) => word.length > 2);
}

/** Same date (or an occurrence on it) and a closely matching title. */
export function findPossibleDuplicates(events: CalendarEventDoc[], draft: CalendarEventInput): CalendarEventDoc[] {
  const words = new Set(normalizeTitle(draft.title));
  return events.filter((event) => {
    if (event.status === 'archived') return false;
    if (event.startDate !== draft.startDate && !occurrenceDates(event).includes(draft.startDate)) return false;
    const other = new Set(normalizeTitle(event.title));
    if (!words.size || !other.size) return event.title.trim().toLowerCase() === draft.title.trim().toLowerCase();
    const shared = [...words].filter((word) => other.has(word)).length;
    return shared / Math.min(words.size, other.size) >= 0.6;
  });
}

export async function searchCalendar(ctx: ToolContext, input: z.infer<z.ZodObject<typeof searchInputShape>>) {
  requireScope(ctx, SCOPES.read);
  if (input.to < input.from) throw new ToolFailure('invalid_input', 'to must be on or after from.');
  const spanDays = (Date.parse(`${input.to}T00:00:00Z`) - Date.parse(`${input.from}T00:00:00Z`)) / 86_400_000;
  if (!(spanDays <= 400)) throw new ToolFailure('invalid_input', 'Search at most 400 days at a time.');
  if (input.includeDrafts) requireScope(ctx, SCOPES.draft);

  const statuses: EventPublicationStatus[] = input.includeDrafts ? ['draft', 'published', 'cancelled'] : ['published', 'cancelled'];
  const events = await guarded(() => listCalendarEvents(ctx.db, statuses));
  const query = input.query?.trim().toLowerCase();
  const matches = events
    .filter((event) => eventOccursInRange(event, input.from, input.to))
    .filter((event) => !input.categories?.length || input.categories.includes(event.category))
    .filter((event) => !query || [event.title, event.description, event.location ?? ''].some((text) => text.toLowerCase().includes(query)))
    .filter((event) => !looksLikeElectionContent(event.title, event.description, event.location, event.cancellationNotice))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title))
    .slice(0, 100);

  const versions = new Map<string, string>();
  if (ctx.scopes.includes(SCOPES.draft)) {
    await guarded(async () => {
      for (const event of matches.filter((item) => item.status === 'draft')) {
        const record = await readCalendarEventPrivate(ctx.db, event.id);
        if (record) versions.set(event.id, record.lastAuditId);
      }
    });
  }
  return {
    from: input.from,
    to: input.to,
    timezone: EVENT_TIMEZONE,
    count: matches.length,
    events: matches.map((event) => summarize(ctx, event, { version: versions.get(event.id), from: input.from, to: input.to })),
    note: 'Only drafts can be changed through ChatGPT. Published and cancelled events are changed by a website editor.',
  };
}

export function createEventId(memberUid: string, key: string): string {
  return `mcp-${sha256Hex(`create\n${memberUid}\n${key}`).slice(0, 40)}`;
}

export function updateAuditId(memberUid: string, eventId: string, key: string): string {
  return `mcp-${sha256Hex(`update\n${memberUid}\n${eventId}\n${key}`).slice(0, 40)}`;
}

export async function createEventDraft(ctx: ToolContext, input: z.infer<z.ZodObject<typeof createInputShape>>) {
  requireWrites(ctx);
  const { idempotencyKey: key, confirmDistinct, ...fields } = input;
  const draft = buildDraft(fields);
  const eventId = createEventId(ctx.memberUid, key);
  const requestHash = sha256Hex(canonicalJson(draft));

  const replay = async () => {
    const existing = await getDoc(doc(ctx.db, MCP_REQUESTS, eventId));
    if (!existing.exists()) return null;
    if (existing.get('requestHash') !== requestHash) {
      throw new ToolFailure('conflict', 'This idempotencyKey was already used for a different draft. Use a new key for a new event.');
    }
    const event = await readCalendarEvent(ctx.db, eventId);
    const record = await readCalendarEventPrivate(ctx.db, eventId);
    return {
      created: true,
      replayed: true,
      event: event ? summarize(ctx, event, { version: record?.lastAuditId }) : null,
      reviewUrl: reviewUrl(ctx, eventId),
    };
  };

  return guarded(async () => {
    const previous = await replay();
    if (previous) return previous;

    const visible = await listCalendarEvents(ctx.db, ['draft', 'published', 'cancelled']);
    const duplicates = findPossibleDuplicates(visible, draft);
    if (duplicates.length && !confirmDistinct) {
      return {
        created: false,
        possibleDuplicates: duplicates.map((event) => summarize(ctx, event)),
        message: 'Possible duplicates found. Ask the member whether this is a different event; if so, retry with confirmDistinct: true.',
      };
    }

    const payload = toFirestorePayload(draft, { createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    try {
      await commitCalendarMutation(ctx.db, {
        eventId,
        payload,
        actorUid: ctx.memberUid,
        action: 'create',
        summary: 'Draft created through ChatGPT.',
        beforeStatus: null,
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(ctx.db, MCP_REQUESTS, eventId), {
            eventId,
            memberUid: ctx.memberUid,
            grantId: ctx.grantId,
            requestHash,
            createdAt: serverTimestamp(),
          }),
      });
    } catch (error) {
      // A concurrent retry with the same key may have won; report its result instead of failing.
      if (isPermissionDenied(error)) {
        // The winning create commits the event and its idempotency record together. A first read can
        // land before that batch is visible, so read once more before treating the denial as final.
        const raced = (await replay()) ?? (await replay());
        if (raced) return raced;
      }
      throw error;
    }
    const event = await readCalendarEvent(ctx.db, eventId);
    return {
      created: true,
      replayed: false,
      event: event ? summarize(ctx, event, { version: eventId }) : null,
      reviewUrl: reviewUrl(ctx, eventId),
      message: 'Draft saved. It is private until a website editor reviews and publishes it.',
    };
  });
}

/** Identifies what an edit asked for, so a reused idempotencyKey can be told apart from a retry. */
export function updateRequestHash(action: string, input: { eventId: string; expectedVersion: string }, request: unknown): string {
  return sha256Hex(canonicalJson({ action, eventId: input.eventId, expectedVersion: input.expectedVersion, request }));
}

async function applyDraftUpdate(
  ctx: ToolContext,
  input: { eventId: string; expectedVersion: string; idempotencyKey: string },
  requestHash: string,
  change: (event: CalendarEventDoc) => { fields: DraftFields; action: string; summary: string },
) {
  const auditId = updateAuditId(ctx.memberUid, input.eventId, input.idempotencyKey);

  // The record is committed with the edit, so it exists exactly when the edit was applied.
  const replay = async () => {
    const existing = await getDoc(doc(ctx.db, MCP_REQUESTS, auditId));
    if (!existing.exists()) return null;
    if (existing.get('requestHash') !== requestHash) {
      throw new ToolFailure('conflict', 'This idempotencyKey was already used for a different change. Use a new key for a new change.');
    }
    const event = await readCalendarEvent(ctx.db, input.eventId);
    const record = await readCalendarEventPrivate(ctx.db, input.eventId);
    return {
      updated: true,
      replayed: true,
      event: event ? summarize(ctx, event, { version: record?.lastAuditId }) : null,
      reviewUrl: reviewUrl(ctx, input.eventId),
    };
  };

  return guarded(async () => {
    const previous = await replay();
    if (previous) return previous;

    const event = await readCalendarEvent(ctx.db, input.eventId);
    if (!event) throw new ToolFailure('not_found', 'No event with that id is visible to this connection.');
    const record = await readCalendarEventPrivate(ctx.db, input.eventId);
    if (!record) throw new ToolFailure('not_found', 'No event with that id is visible to this connection.');

    if (event.status !== 'draft') {
      throw new ToolFailure(
        'not_a_draft',
        `This event is ${event.status}. ChatGPT can only change drafts; a website editor makes changes to published events.`,
        { reviewUrl: reviewUrl(ctx, event.id) },
      );
    }
    if (record.lastAuditId !== input.expectedVersion) {
      throw new ToolFailure('conflict', 'The draft changed since you last read it. Search again and reapply the change.', {
        currentVersion: record.lastAuditId,
      });
    }
    const next = change(event);
    const draft = buildDraft(next.fields);
    const payload = {
      ...toFirestorePayload(draft, { createdAt: event.createdAt, updatedAt: serverTimestamp() }),
      groupId: event.groupId ?? null,
    };
    try {
      await commitCalendarMutation(ctx.db, {
        eventId: event.id,
        payload,
        actorUid: ctx.memberUid,
        action: next.action,
        summary: next.summary,
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: record,
        auditId,
        channel: { via: 'mcp', previousAuditId: input.expectedVersion },
        extend: (batch) =>
          batch.set(doc(ctx.db, MCP_REQUESTS, auditId), {
            eventId: event.id,
            memberUid: ctx.memberUid,
            grantId: ctx.grantId,
            requestHash,
            kind: 'update',
            createdAt: serverTimestamp(),
          }),
      });
    } catch (error) {
      if (isPermissionDenied(error)) {
        // A concurrent request with the same key may have won: the same change replays, a different one is refused.
        const settled = await settleDeniedUpdate({
          replay,
          versionChanged: async () => {
            const latest = await readCalendarEventPrivate(ctx.db, event.id);
            return Boolean(latest && latest.lastAuditId !== input.expectedVersion);
          },
        });
        if (settled.outcome === 'replayed') return settled.value;
        if (settled.outcome === 'conflict') {
          const latest = await readCalendarEventPrivate(ctx.db, event.id);
          throw new ToolFailure('conflict', 'Someone else changed the draft at the same time. Search again and reapply the change.', {
            currentVersion: latest?.lastAuditId,
          });
        }
      }
      throw error;
    }
    const saved = await readCalendarEvent(ctx.db, event.id);
    return { updated: true, replayed: false, event: saved ? summarize(ctx, saved, { version: auditId }) : null, reviewUrl: reviewUrl(ctx, event.id) };
  });
}

export async function updateEventDraft(ctx: ToolContext, input: z.infer<z.ZodObject<typeof updateInputShape>>) {
  requireWrites(ctx);
  const changes = draftChangesSchema.parse(input.changes);
  if (!Object.keys(changes).length) throw new ToolFailure('invalid_input', 'No changes were given.');
  return applyDraftUpdate(ctx, input, updateRequestHash('update', input, changes), (event) => {
    if (
      event.sourceMedium === 'direct-confirmation'
      && changes.sourceMedium === undefined
      && changes.sourceAttribution !== undefined
      && (changes.sourceAttribution?.trim() || null) !== (event.sourceAttribution ?? null)
    ) {
      throw new ToolFailure(
        'invalid_input',
        'A website editor recorded a direct confirmation for this draft. ChatGPT cannot reword it. To give a different source, set sourceMedium to online or offline with its own description.',
      );
    }
    const fields = { ...fieldsFromEvent(event) } as Record<string, unknown>;
    // Replacing an editor's direct confirmation drops its description unless a new one is given.
    if (event.sourceMedium === 'direct-confirmation' && changes.sourceMedium !== undefined && changes.sourceAttribution === undefined) {
      fields.sourceAttribution = null;
    }
    for (const [key, value] of Object.entries(changes)) {
      if (value !== undefined) fields[key] = value;
    }
    return {
      fields: fields as DraftFields,
      action: 'update',
      summary: `Draft updated through ChatGPT (${Object.keys(changes).sort().join(', ')}).`,
    };
  });
}

/** What a website editor must still confirm before publishing, using the publish rules of the site validator. */
export function publicationChecklist(event: CalendarEventDoc): string[] {
  const asPublished = {
    ...fieldsFromEvent(event),
    timeKnown: event.timeKnown,
    timezone: EVENT_TIMEZONE,
    status: 'published',
    cancellationNotice: null,
    demonstration: false,
    verificationStatus: event.verificationStatus,
    verifiedDate: event.verifiedDate ?? null,
    groupId: event.groupId ?? null,
  };
  const parsed = calendarEventInputSchema.safeParse(asPublished);
  const problems = parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
  if (!hasSourceAttribution(event)) {
    problems.push(
      'Attribute the source: a link for an online source, or a description of the offline source or of the direct confirmation.',
    );
  }
  if (event.verificationStatus !== 'verified') {
    problems.push(
      'A website editor confirms the details against the source and marks the event verified. The verification date fills in with today’s date (America/New_York) and can be set earlier if the information was verified before today.',
    );
  }
  return [...new Set(problems)];
}

export async function requestPublication(ctx: ToolContext, input: z.infer<z.ZodObject<typeof publicationInputShape>>) {
  requireWrites(ctx);
  const blocked = electionNotificationBlockReason(input.note);
  if (blocked) throw new ToolFailure('election_policy', blocked);
  const note = input.note?.trim() || null;
  const result = await applyDraftUpdate(ctx, input, updateRequestHash('request-publication', input, { note }), (event) => ({
    fields: { ...fieldsFromEvent(event), verificationStatus: 'needs-review' },
    action: 'request-publication',
    summary: input.note?.trim()
      ? `Publication review requested through ChatGPT. Note: ${input.note.trim().slice(0, 300)}`
      : 'Publication review requested through ChatGPT.',
  }));
  const event = await guarded(() => readCalendarEvent(ctx.db, input.eventId));
  return {
    ...result,
    published: false,
    checklist: event ? publicationChecklist(event) : [],
    message: 'Review requested. ChatGPT cannot publish. A website editor opens the review link, checks the details and publishes.',
  };
}
