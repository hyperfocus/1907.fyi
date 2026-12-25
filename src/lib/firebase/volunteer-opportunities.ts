import {
  collection,
  collectionGroup,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  Timestamp,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { occurrencesFor, type Schedulable } from '../calendar';
import { organizerContactLabelForVisibility } from '../volunteers/contact';
import { isOpportunityOver, registrationClosesAtDate, todayEastern } from '../volunteers/schedule';
import type {
  OpportunityStatus,
  VolunteerAuditRecord,
  VolunteerOpportunityDoc,
  VolunteerOpportunityPrivateRecord,
  VolunteerOpportunityRecord,
  VolunteerRegistrationDoc,
  VolunteerRegistrationRecord,
} from '../volunteers/types';
import { GENERAL_ROLE_ID, opportunityRoles, registrationRoleId } from '../volunteers/types';
import {
  canTransitionOpportunity,
  deriveCapacityStatus,
  parseVolunteerOpportunityInput,
  planOpportunityRoles,
  toOpportunityFirestorePayload,
  type VolunteerOpportunityInput,
} from '../volunteers/validate';
import {
  isSeriesId,
  isValidStoredApproval,
  MAX_SERIES_OCCURRENCES,
  missingSeriesDates,
  sameSeriesApproval,
  seriesApprovalChanges,
  seriesDateInput,
  seriesOccurrenceId,
  seriesScheduleChangeError,
  seriesTemplateFrom,
  type SeriesApproval,
} from '../volunteers/series';
import {
  VOLUNTEER_INVITATIONS_COLLECTION,
  invitationIdFor,
  invitationSponsorCurrent,
  type VolunteerInvitationRecord,
} from '../volunteers/invitations';
import { formatDateWithWeekday } from '../dates';
import { resolveAfterCommit } from './volunteer-commit';
import { assertOperationalMutationsAllowed } from './write-env';
import { getFirestoreDb } from './client';

const OPPORTUNITIES = 'volunteerOpportunities';
const PRIVATE = 'volunteerOpportunityPrivate';
const AUDITS = 'volunteerAudits';

/** Per-request page sizes (Spark-friendly). UI loads further pages via Load More. */
export const VOLUNTEER_QUERY_LIMITS = {
  publicOpportunities: 100,
  managedOpportunities: 100,
  myRegistrations: 50,
  opportunityRegistrations: 200,
  opportunityAudits: 40,
} as const;

export type VolunteerPage<T> = {
  items: T[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
};

export type VolunteerCommitResult<T> = {
  value: T;
  refreshError?: string;
};

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function asDoc(id: string, data: VolunteerOpportunityRecord): VolunteerOpportunityDoc {
  return { id, ...data };
}

function newAuditId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function closesAtTimestamp(opportunity: Parameters<typeof registrationClosesAtDate>[0]): Timestamp {
  return Timestamp.fromDate(registrationClosesAtDate(opportunity));
}

export function opportunityDetailHref(opportunityId: string): string {
  return `/volunteer/opportunity/?id=${encodeURIComponent(opportunityId)}`;
}

export function opportunityToSchedulable(opportunity: VolunteerOpportunityDoc): Schedulable {
  return {
    id: opportunity.id,
    title: opportunity.title,
    description: opportunity.description,
    category: 'volunteer',
    startDate: opportunity.startDate,
    startTime: opportunity.timeKnown && opportunity.startTime ? opportunity.startTime : undefined,
    endTime: opportunity.timeKnown && opportunity.endTime ? opportunity.endTime : undefined,
    location: opportunity.location ?? undefined,
    href: opportunityDetailHref(opportunity.id),
    demonstration: false,
    repeats: 'none',
    official: opportunity.origin === 'lodge-official',
    origin: opportunity.origin,
    sourceTitle: opportunity.sourceType ?? undefined,
    sourceUrl: opportunity.sourceUrl ?? undefined,
    status: opportunity.status,
    cancellationNotice: opportunity.cancellationNotice ?? undefined,
    volunteersRequested: opportunity.volunteersRequested,
    confirmedCount: opportunity.confirmedCount,
  };
}

export function publicOccurrencesFromOpportunities(opportunities: VolunteerOpportunityDoc[]) {
  return opportunities
    .filter((item) => item.status === 'open' || item.status === 'filled' || item.status === 'cancelled')
    .flatMap((item) => {
      const base = opportunityToSchedulable(item);
      return occurrencesFor(base).map((occurrence) => ({
        ...occurrence,
        href: opportunityDetailHref(item.id),
      }));
    });
}

interface OpportunityMutation {
  opportunityId: string;
  payload: Record<string, unknown>;
  uid: string;
  action: string;
  summary: string;
  beforeStatus?: OpportunityStatus | null;
  afterStatus: OpportunityStatus;
  existingPrivate?: VolunteerOpportunityPrivateRecord | null;
  organizerContactLabel?: string | null;
  /** Only when creating one date of a recurring schedule: the approved schedule, kept on its create audit. */
  series?: { seriesId: string; approval: SeriesApproval };
  /** Organizer confirmation that a restricted source may be released. Omitted keeps the stored value. */
  sourceReleaseConfirmed?: boolean;
}

/** Stages the audit, private record and opportunity writes on a batch or a transaction. */
function stageOpportunityMutation(
  put: (ref: DocumentReference<DocumentData>, data: DocumentData) => void,
  input: OpportunityMutation,
  auditId: string,
): void {
  const opportunityRef = doc(db(), OPPORTUNITIES, input.opportunityId);
  const privateRef = doc(db(), PRIVATE, input.opportunityId);
  const auditRef = doc(db(), AUDITS, auditId);
  const now = serverTimestamp();

  const series =
    !input.existingPrivate && input.series
      ? { seriesDates: input.series.approval.dates, seriesTemplate: input.series.approval.template }
      : {};

  put(auditRef, {
    opportunityId: input.opportunityId,
    action: input.action,
    at: now,
    byUid: input.uid,
    summary: input.summary,
    beforeStatus: input.beforeStatus ?? null,
    afterStatus: input.afterStatus,
    registrationUid: null,
    registrationStatus: null,
    ...series,
  } satisfies Omit<VolunteerAuditRecord, 'at'> & { at: unknown });
  put(privateRef, {
    opportunityId: input.opportunityId,
    createdByUid: input.existingPrivate?.createdByUid ?? input.uid,
    updatedByUid: input.uid,
    lastAuditId: auditId,
    organizerContactLabel:
      input.organizerContactLabel !== undefined
        ? input.organizerContactLabel
        : (input.existingPrivate?.organizerContactLabel ?? null),
    restrictedSourceUrl: input.existingPrivate?.restrictedSourceUrl ?? null,
    restrictedSourceNote: input.existingPrivate?.restrictedSourceNote ?? null,
    sourceNote: input.existingPrivate?.sourceNote ?? null,
    sourceReleaseConfirmed:
      input.sourceReleaseConfirmed ?? input.existingPrivate?.sourceReleaseConfirmed ?? false,
    createdAt: input.existingPrivate?.createdAt ?? now,
    updatedAt: now,
  } satisfies Omit<VolunteerOpportunityPrivateRecord, 'createdAt' | 'updatedAt'> & {
    createdAt: unknown;
    updatedAt: unknown;
  });
  put(opportunityRef, input.payload);
}

async function commitOpportunityMutation(input: OpportunityMutation): Promise<void> {
  assertOperationalMutationsAllowed('Volunteer');
  const auditId = input.existingPrivate ? newAuditId() : input.opportunityId;
  const batch = writeBatch(db());
  stageOpportunityMutation(
    (ref, data) => {
      batch.set(ref, data);
    },
    input,
    auditId,
  );
  await batch.commit();
}

function organizerContactFromInput(input: VolunteerOpportunityInput): string | null {
  return organizerContactLabelForVisibility(input.contactVisibility, input.contactLabel);
}

function publicStatusConstraints(extra: QueryConstraint[] = []) {
  return [
    where('status', 'in', ['open', 'filled', 'cancelled', 'completed']),
    ...extra,
  ];
}

/** Upcoming / still-open public opportunities (registrationClosesAt >= now), cursor-paginated. */
export async function listUpcomingPublicVolunteerOpportunitiesPage(
  pageSize = VOLUNTEER_QUERY_LIMITS.publicOpportunities,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerOpportunityDoc>> {
  const constraints: QueryConstraint[] = [
    ...publicStatusConstraints([
      where('registrationClosesAt', '>=', Timestamp.now()),
      orderBy('registrationClosesAt', 'asc'),
      orderBy('startDate', 'asc'),
    ]),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), OPPORTUNITIES), ...constraints));
  return {
    items: snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** Past public opportunities (registrationClosesAt < now), newest first. */
export async function listPastPublicVolunteerOpportunitiesPage(
  pageSize = VOLUNTEER_QUERY_LIMITS.publicOpportunities,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerOpportunityDoc>> {
  const constraints: QueryConstraint[] = [
    ...publicStatusConstraints([
      where('registrationClosesAt', '<', Timestamp.now()),
      orderBy('registrationClosesAt', 'desc'),
      orderBy('startDate', 'desc'),
    ]),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), OPPORTUNITIES), ...constraints));
  return {
    items: snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/**
 * Open or filled opportunities a committee or group sponsors whose sign-up has not closed, soonest
 * first. Drafts, archived, cancelled and past records are never returned.
 */
export async function listGroupVolunteerOpportunities(
  groupId: string,
  pageSize = 20,
): Promise<VolunteerOpportunityDoc[]> {
  const snap = await getDocs(
    query(
      collection(db(), OPPORTUNITIES),
      where('groupId', '==', groupId),
      where('status', 'in', ['open', 'filled']),
      where('registrationClosesAt', '>=', Timestamp.now()),
      orderBy('registrationClosesAt', 'asc'),
      limit(pageSize),
    ),
  );
  return snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord));
}

/**
 * First page of upcoming public opportunities only.
 * Calendar, agenda, and boards must use listUpcomingPublicVolunteerOpportunitiesPage
 * (and past-page helpers) with Load More / cursor pagination — never assume one page is complete.
 */
export async function listPublicVolunteerOpportunities(): Promise<VolunteerOpportunityDoc[]> {
  const page = await listUpcomingPublicVolunteerOpportunitiesPage();
  return page.items;
}

export async function listManagedVolunteerOpportunitiesPage(
  pageSize = VOLUNTEER_QUERY_LIMITS.managedOpportunities,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerOpportunityDoc>> {
  const constraints: QueryConstraint[] = [orderBy('updatedAt', 'desc'), limit(pageSize)];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), OPPORTUNITIES), ...constraints));
  return {
    items: snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** First managed page only — use listManagedVolunteerOpportunitiesPage + Load More for the rest. */
export async function listManagedVolunteerOpportunities(): Promise<VolunteerOpportunityDoc[]> {
  const page = await listManagedVolunteerOpportunitiesPage();
  return page.items;
}

export async function getVolunteerOpportunity(id: string): Promise<VolunteerOpportunityDoc | null> {
  const snap = await getDoc(doc(db(), OPPORTUNITIES, id));
  if (!snap.exists()) return null;
  return asDoc(snap.id, snap.data() as VolunteerOpportunityRecord);
}

/** Never answered from the local cache: offline, it fails rather than returning an older copy. */
export async function getVolunteerOpportunityFromServer(id: string): Promise<VolunteerOpportunityDoc | null> {
  const snap = await getDocFromServer(doc(db(), OPPORTUNITIES, id));
  if (!snap.exists()) return null;
  return asDoc(snap.id, snap.data() as VolunteerOpportunityRecord);
}

export async function getVolunteerOpportunityPrivate(
  id: string,
): Promise<VolunteerOpportunityPrivateRecord | null> {
  const snap = await getDoc(doc(db(), PRIVATE, id));
  if (!snap.exists()) return null;
  return snap.data() as VolunteerOpportunityPrivateRecord;
}

export async function createVolunteerOpportunity(
  raw: unknown,
  uid: string,
  options: { series?: { seriesId: string; approval: SeriesApproval } } = {},
): Promise<VolunteerOpportunityDoc> {
  const input = parseVolunteerOpportunityInput(raw);
  if (input.status !== 'draft' && input.status !== 'open') {
    throw new Error('New opportunities must start as draft or open.');
  }
  const ref = options.series
    ? doc(db(), OPPORTUNITIES, seriesOccurrenceId(options.series.seriesId, input.startDate))
    : doc(collection(db(), OPPORTUNITIES));
  const payload = toOpportunityFirestorePayload(
    input,
    { createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
    0,
    {
      roles: planOpportunityRoles(input, null),
      hasRegistrationHistory: false,
      registrationClosesAt: closesAtTimestamp({
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        timeKnown: input.timeKnown,
        endTime: input.timeKnown ? (input.endTime ?? null) : null,
        timezone: input.timezone,
      }),
      seriesId: options.series?.seriesId ?? null,
    },
  );
  await commitOpportunityMutation({
    opportunityId: ref.id,
    payload: { ...payload },
    uid,
    action: 'create',
    summary: options.series
      ? `Created “${payload.title}” for ${payload.startDate} as ${payload.status}, one of ${options.series.approval.dates.length} dates in a repeating schedule.`
      : `Created “${payload.title}” as ${payload.status}.`,
    afterStatus: payload.status,
    organizerContactLabel: organizerContactFromInput(input),
    series: options.series,
  });
  return asDoc(ref.id, payload as VolunteerOpportunityRecord);
}

export async function updateVolunteerOpportunity(
  id: string,
  raw: unknown,
  uid: string,
  options: { sourceReleaseConfirmed?: boolean } = {},
): Promise<VolunteerOpportunityDoc> {
  const existing = await getVolunteerOpportunity(id);
  if (!existing) throw new Error('Opportunity not found');
  const privateMeta = await getVolunteerOpportunityPrivate(id);
  const input = parseVolunteerOpportunityInput(raw);

  if (input.volunteersRequested < existing.confirmedCount) {
    throw new Error(
      `Cannot reduce requested volunteers below the ${existing.confirmedCount} confirmed registration(s).`,
    );
  }

  if (
    !canTransitionOpportunity(existing.status, input.status, {
      confirmedCount: existing.confirmedCount,
      volunteersRequested: input.volunteersRequested,
    })
  ) {
    throw new Error(`Cannot change status from ${existing.status} to ${input.status}.`);
  }

  const scheduleError = seriesScheduleChangeError(existing, input);
  if (scheduleError) throw new Error(scheduleError);

  // Confirmed counts per role come from the record just read; the rules refuse the write if a
  // member signs up or cancels before it commits.
  const roles = planOpportunityRoles(input, existing);

  const payload = toOpportunityFirestorePayload(
    input,
    { createdAt: existing.createdAt, updatedAt: serverTimestamp() },
    existing.confirmedCount,
    {
      roles,
      hasRegistrationHistory: existing.hasRegistrationHistory === true,
      registrationClosesAt: closesAtTimestamp({
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        timeKnown: input.timeKnown,
        endTime: input.timeKnown ? (input.endTime ?? null) : null,
        timezone: input.timezone,
      }),
      seriesId: existing.seriesId ?? null,
    },
  );

  await commitOpportunityMutation({
    opportunityId: id,
    payload: { ...payload },
    uid,
    action: 'update',
    summary: `Updated “${payload.title}” (${existing.status} → ${payload.status}).`,
    beforeStatus: existing.status,
    afterStatus: payload.status,
    existingPrivate: privateMeta,
    organizerContactLabel: organizerContactFromInput(input),
    sourceReleaseConfirmed: options.sourceReleaseConfirmed,
  });
  return asDoc(id, payload as VolunteerOpportunityRecord);
}

export async function setVolunteerOpportunityStatus(
  id: string,
  status: OpportunityStatus,
  uid: string,
  extras: { cancellationNotice?: string | null } = {},
): Promise<VolunteerOpportunityDoc> {
  const existing = await getVolunteerOpportunity(id);
  if (!existing) throw new Error('Opportunity not found');
  const privateMeta = await getVolunteerOpportunityPrivate(id);

  if (
    !canTransitionOpportunity(existing.status, status, {
      confirmedCount: existing.confirmedCount,
      volunteersRequested: existing.volunteersRequested,
    })
  ) {
    throw new Error(`Cannot change status from ${existing.status} to ${status}.`);
  }

  const nextStatus = deriveCapacityStatus(status, existing.confirmedCount, existing.volunteersRequested);
  const payload: VolunteerOpportunityRecord = {
    ...existing,
    status: nextStatus,
    cancellationNotice:
      nextStatus === 'cancelled'
        ? (extras.cancellationNotice?.trim() || existing.cancellationNotice || null)
        : null,
    hasRegistrationHistory: existing.hasRegistrationHistory === true,
    registrationClosesAt: existing.registrationClosesAt ?? closesAtTimestamp(existing),
    updatedAt: serverTimestamp(),
  };

  if (nextStatus === 'cancelled' && (!payload.cancellationNotice || payload.cancellationNotice.length < 8)) {
    throw new Error('Cancellation notice is required (at least 8 characters).');
  }

  const { id: _id, ...record } = { ...payload, id: existing.id };
  void _id;

  await commitOpportunityMutation({
    opportunityId: id,
    payload: record,
    uid,
    action: nextStatus === 'cancelled' ? 'cancel' : nextStatus === 'archived' ? 'archive' : 'status',
    summary: `Set “${existing.title}” to ${nextStatus}.`,
    beforeStatus: existing.status,
    afterStatus: nextStatus,
    existingPrivate: privateMeta,
  });
  return asDoc(id, record as VolunteerOpportunityRecord);
}

/** Every date of a schedule, drafts included (managers only), earliest first. */
export async function listManagedSeriesOccurrences(seriesId: string): Promise<VolunteerOpportunityDoc[]> {
  if (!isSeriesId(seriesId)) return [];
  const snap = await getDocs(
    query(
      collection(db(), OPPORTUNITIES),
      where('seriesId', '==', seriesId),
      orderBy('startDate', 'asc'),
      limit(MAX_SERIES_OCCURRENCES + 1),
    ),
  );
  return snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord));
}

/** Published dates of a schedule (never drafts or archives), earliest first. */
export async function listPublicSeriesOccurrences(seriesId: string): Promise<VolunteerOpportunityDoc[]> {
  if (!isSeriesId(seriesId)) return [];
  const snap = await getDocs(
    query(
      collection(db(), OPPORTUNITIES),
      where('seriesId', '==', seriesId),
      ...publicStatusConstraints([orderBy('startDate', 'asc')]),
      limit(MAX_SERIES_OCCURRENCES + 1),
    ),
  );
  return snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord));
}

export interface VolunteerSeriesState {
  seriesId: string;
  /**
   * The schedule as the organizer approved it, read from the saved dates' create audits. Null when
   * nothing is saved yet, or when it cannot be established (then `problem` says why).
   */
  approval: SeriesApproval | null;
  /** Set when dates exist but their approved schedule cannot be confirmed; needs organizer review. */
  problem: string | null;
  /** Every approved date, or null when there is no confirmed approval. */
  planned: string[] | null;
  occurrences: VolunteerOpportunityDoc[];
  /** Approved dates with no saved document yet. */
  missing: string[];
  drafts: VolunteerOpportunityDoc[];
}

const SERIES_REVIEW_MESSAGE =
  'The details this schedule was approved with could not be confirmed for every saved date, so nothing more will be saved or published automatically. Review the saved dates one at a time, and post any missing dates as a new schedule.';

/** A schedule whose approved details cannot be confirmed. Nothing is written until an organizer reviews it. */
export class VolunteerSeriesReviewError extends Error {
  constructor(
    message: string,
    readonly seriesId: string,
  ) {
    super(message);
    this.name = 'VolunteerSeriesReviewError';
  }
}

/** The schedule being confirmed differs from the one already partly saved under the same id. */
export class VolunteerSeriesMismatchError extends Error {
  constructor(
    readonly seriesId: string,
    readonly changes: string[],
  ) {
    super(
      `This form no longer matches the schedule that was partly saved (changed: ${changes.join(', ')}). Nothing was saved. Save the form as a new schedule, or finish the earlier one from its schedule panel.`,
    );
    this.name = 'VolunteerSeriesMismatchError';
  }
}

/**
 * The approved schedule for a new repeating opportunity: the editor input parsed once, with role ids
 * assigned once, so every date shares them and a retry can be compared field by field.
 */
export function prepareVolunteerSeriesApproval(raw: unknown, dates: readonly string[]): SeriesApproval {
  const sorted = [...dates].sort();
  const parsed = parseVolunteerOpportunityInput({
    ...(raw as Record<string, unknown>),
    startDate: sorted[0],
    endDate: null,
    status: 'draft',
    cancellationNotice: null,
  });
  const planned = planOpportunityRoles(parsed, null);
  const roles = Object.entries(planned.roles)
    .sort(([, a], [, b]) => a.order - b.order)
    .map(([id, role]) => ({ id, name: role.name, description: role.description, capacity: role.capacity }));
  return { dates: sorted, template: seriesTemplateFrom({ ...parsed, roles }) };
}

/** The create audit's approval for one date: null when there is no audit, 'invalid' when it is unusable. */
async function readCreateApproval(opportunityId: string): Promise<SeriesApproval | null | 'invalid'> {
  const snap = await getDoc(doc(db(), AUDITS, opportunityId));
  if (!snap.exists()) return null;
  const audit = snap.data() as VolunteerAuditRecord;
  if (audit.action !== 'create' || audit.opportunityId !== opportunityId) return 'invalid';
  const approval = { dates: audit.seriesDates, template: audit.seriesTemplate };
  return isValidStoredApproval(approval) ? { dates: [...approval.dates].sort(), template: approval.template } : 'invalid';
}

export async function getVolunteerSeriesState(seriesId: string): Promise<VolunteerSeriesState> {
  const occurrences = await listManagedSeriesOccurrences(seriesId);
  let approval: SeriesApproval | null = null;
  let problem: string | null = null;
  if (occurrences.length) {
    // Every saved date must have been created from the same approved schedule.
    const approvals = await Promise.all(occurrences.map((item) => readCreateApproval(item.id)));
    const first = approvals[0];
    const consistent =
      first &&
      first !== 'invalid' &&
      approvals.every((other) => other && other !== 'invalid' && sameSeriesApproval(other, first)) &&
      occurrences.every((item) => first.dates.includes(item.startDate));
    if (consistent) approval = first;
    else problem = SERIES_REVIEW_MESSAGE;
  }
  return {
    seriesId,
    approval,
    problem,
    planned: approval?.dates ?? null,
    occurrences,
    missing: approval ? missingSeriesDates(approval.dates, occurrences.map((item) => item.startDate)) : [],
    drafts: occurrences.filter((item) => item.status === 'draft'),
  };
}

export type VolunteerSeriesProgress = {
  phase: 'save' | 'publish';
  /** Dates saved so far, or draft dates checked so far when publishing. */
  done: number;
  total: number;
  /** Dates this run actually published (publish phase only). */
  published?: number;
};

export interface VolunteerSeriesPublishResult {
  total: number;
  /** Dates this run published. */
  published: number;
  /** Dates found already open or filled (published earlier or by another organizer). */
  alreadyPublished: number;
  /** Dates found cancelled, completed or archived; never reopened. */
  leftAsIs: Array<{ date: string; status: OpportunityStatus }>;
}

export interface VolunteerSeriesResult {
  seriesId: string;
  total: number;
  /** Dates this call created. */
  created: number;
  /** True when part of the same approved schedule was already saved. */
  resumed: boolean;
  /** Present when the call also published. */
  publication: VolunteerSeriesPublishResult | null;
}

/**
 * A schedule that is not completely saved or published. Nothing in it is published until every
 * date is saved; running the same operation again finishes it without creating duplicates.
 */
export class VolunteerSeriesIncompleteError extends Error {
  constructor(
    message: string,
    readonly seriesId: string,
    readonly phase: 'save' | 'publish',
    readonly done: number,
    readonly total: number,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'VolunteerSeriesIncompleteError';
  }
}

type SeriesFault = {
  phase: 'save' | 'publish';
  at: number;
  /** `pause` waits until `releaseVolunteerSeriesPauseForTests` before writing. */
  mode: 'before-write' | 'after-write' | 'pause';
  /** Make the read that checks the outcome fail too. */
  reconcile?: 'fail';
};
let seriesFault: SeriesFault | null = null;
let reconcileFault = false;
let seriesPause: (() => void) | null = null;

/** Emulator browser tests only (exposed through the gated `__1907TestAuth`). */
export function armVolunteerSeriesFaultForTests(fault: SeriesFault | null): void {
  seriesFault = fault;
  reconcileFault = false;
}

/** Emulator browser tests only: whether a `pause` fault is holding a write. */
export function volunteerSeriesPausedForTests(): boolean {
  return seriesPause !== null;
}

/** Emulator browser tests only: let a paused write continue. */
export function releaseVolunteerSeriesPauseForTests(): void {
  const release = seriesPause;
  seriesPause = null;
  release?.();
}

async function withSeriesFault<T>(phase: 'save' | 'publish', index: number, write: () => Promise<T>): Promise<T> {
  const fault = seriesFault;
  if (!fault || fault.phase !== phase || fault.at !== index) return write();
  seriesFault = null;
  reconcileFault = fault.reconcile === 'fail';
  if (fault.mode === 'pause') {
    await new Promise<void>((resolve) => {
      seriesPause = resolve;
    });
    return write();
  }
  if (fault.mode === 'before-write') throw new Error('Simulated interruption before the write.');
  await write();
  throw new Error('Simulated lost response after the write.');
}

function assertReconcileAvailable() {
  if (!reconcileFault) return;
  reconcileFault = false;
  throw new Error('Simulated unavailable read.');
}

/**
 * After a failed create, whether this date was saved from this approved schedule: its create audit
 * (same id, written in the same batch) must hold the same approval. A document with the series id
 * alone proves nothing.
 */
async function reconcileSeriesCreate(
  opportunityId: string,
  approval: SeriesApproval,
): Promise<'saved' | 'conflict' | 'missing' | 'unknown'> {
  try {
    assertReconcileAvailable();
    const stored = await readCreateApproval(opportunityId);
    if (stored === 'invalid') return 'conflict';
    if (stored) return sameSeriesApproval(stored, approval) ? 'saved' : 'conflict';
    return (await getVolunteerOpportunity(opportunityId)) ? 'unknown' : 'missing';
  } catch {
    return 'unknown';
  }
}

/**
 * Save every date of a recurring schedule as its own draft opportunity, then publish them if asked.
 * Dates are written one at a time (Firestore rules limit how many documents one request may check),
 * with deterministic ids, so repeating the call—after a double submit, a lost response, a reload or
 * another organizer finishing the same schedule—only fills in what is missing.
 *
 * Missing dates are always created from the approval stored when the schedule was first saved,
 * never from a saved date (which may have been edited since). With `approval`, the call refuses to
 * continue a partly saved schedule that differs from it; without it, it finishes the stored one.
 */
export async function saveVolunteerSeries(
  request: { seriesId: string; approval?: SeriesApproval; publish: boolean },
  uid: string,
  onProgress: (progress: VolunteerSeriesProgress) => void = () => {},
): Promise<VolunteerSeriesResult> {
  assertOperationalMutationsAllowed('Volunteer');
  const { seriesId } = request;
  if (!isSeriesId(seriesId)) throw new Error('This schedule is not valid. Start again.');

  const state = await getVolunteerSeriesState(seriesId);
  if (state.problem) throw new VolunteerSeriesReviewError(state.problem, seriesId);
  const resumed = state.occurrences.length > 0;
  let approval: SeriesApproval;
  if (state.approval) {
    approval = state.approval;
    if (request.approval) {
      const changes = seriesApprovalChanges(state.approval, request.approval);
      if (changes.length) throw new VolunteerSeriesMismatchError(seriesId, changes);
    }
  } else {
    if (!request.approval) throw new Error('Nothing has been saved for this schedule yet.');
    approval = request.approval;
  }
  if (!isValidStoredApproval(approval)) {
    throw new Error(`A repeating schedule needs between 1 and ${MAX_SERIES_OCCURRENCES} different dates.`);
  }

  // A schedule that could not be published is refused before any date is written.
  parseVolunteerOpportunityInput(seriesDateInput(approval, approval.dates[0]!, request.publish ? 'open' : 'draft'));

  const saved = new Set(state.occurrences.map((item) => item.startDate));
  const total = approval.dates.length;
  let created = 0;
  let writes = 0;
  onProgress({ phase: 'save', done: saved.size, total });
  for (const date of approval.dates) {
    if (saved.has(date)) continue;
    writes += 1;
    const id = seriesOccurrenceId(seriesId, date);
    try {
      await withSeriesFault('save', writes, () =>
        createVolunteerOpportunity(seriesDateInput(approval, date, 'draft'), uid, { series: { seriesId, approval } }),
      );
      created += 1;
    } catch (error) {
      const outcome = await reconcileSeriesCreate(id, approval);
      if (outcome === 'conflict') {
        throw new VolunteerSeriesReviewError(
          `${formatDateWithWeekday(date)} was already saved with different details. ${SERIES_REVIEW_MESSAGE}`,
          seriesId,
        );
      }
      if (outcome !== 'saved') {
        const unknown = outcome === 'unknown' ? ` Whether ${formatDateWithWeekday(date)} was saved could not be confirmed.` : '';
        throw new VolunteerSeriesIncompleteError(
          `${saved.size} of ${total} dates are saved. Nothing has been published.${unknown} Choose Finish saving to save the rest.`,
          seriesId,
          'save',
          saved.size,
          total,
          error,
        );
      }
    }
    saved.add(date);
    onProgress({ phase: 'save', done: saved.size, total });
  }

  const publication = request.publish ? await publishVolunteerSeries(seriesId, uid, onProgress) : null;
  return { seriesId, total, created, resumed, publication };
}

type SeriesPublishOutcome =
  | 'published'
  | 'already-published'
  | 'cancelled'
  | 'completed'
  | 'archived'
  | 'missing'
  | 'conflict'
  | 'failed'
  | 'unknown';

function outcomeForStatus(status: OpportunityStatus): SeriesPublishOutcome {
  if (status === 'open' || status === 'filled') return 'already-published';
  if (status === 'draft') return 'failed';
  return status;
}

/**
 * Publish one draft date in a transaction: it writes only if the date is still a draft of this
 * schedule when the write commits, from the record as it is then, so a date another organizer
 * cancelled, archived or edited meanwhile is never reopened or overwritten.
 */
async function publishSeriesDraft(seriesId: string, opportunityId: string, uid: string, auditId: string): Promise<SeriesPublishOutcome> {
  const opportunityRef = doc(db(), OPPORTUNITIES, opportunityId);
  const privateRef = doc(db(), PRIVATE, opportunityId);
  return runTransaction(db(), async (tx) => {
    const snap = await tx.get(opportunityRef);
    if (!snap.exists()) return 'missing';
    const existing = asDoc(snap.id, snap.data() as VolunteerOpportunityRecord);
    if (existing.seriesId !== seriesId) return 'conflict';
    if (existing.status !== 'draft') return outcomeForStatus(existing.status);
    const privateSnap = await tx.get(privateRef);
    const nextStatus = deriveCapacityStatus('open', existing.confirmedCount, existing.volunteersRequested);
    const { id: _id, ...record } = {
      ...existing,
      status: nextStatus,
      cancellationNotice: null,
      hasRegistrationHistory: existing.hasRegistrationHistory === true,
      registrationClosesAt: existing.registrationClosesAt ?? closesAtTimestamp(existing),
      updatedAt: serverTimestamp(),
    };
    void _id;
    stageOpportunityMutation(
      (ref, data) => {
        tx.set(ref, data);
      },
      {
        opportunityId,
        payload: record,
        uid,
        action: 'status',
        summary: `Published “${existing.title}” for ${existing.startDate}, one date of a repeating schedule.`,
        beforeStatus: 'draft',
        afterStatus: nextStatus,
        existingPrivate: privateSnap.exists() ? (privateSnap.data() as VolunteerOpportunityPrivateRecord) : null,
      },
      auditId,
    );
    return 'published';
  });
}

/** After a failed publish, what actually happened to the date: its own audit proves this run's write. */
async function reconcileSeriesPublish(opportunityId: string, auditId: string): Promise<SeriesPublishOutcome> {
  try {
    assertReconcileAvailable();
    if ((await getDoc(doc(db(), AUDITS, auditId))).exists()) return 'published';
    const now = await getVolunteerOpportunity(opportunityId);
    return now ? outcomeForStatus(now.status) : 'missing';
  } catch {
    return 'unknown';
  }
}

/**
 * Publish the draft dates of a schedule, only once every approved date is saved. Dates already open
 * or filled are counted as already published; cancelled, completed and archived dates are left as
 * they are. The first date that fails, or whose outcome cannot be confirmed, stops the run.
 */
export async function publishVolunteerSeries(
  seriesId: string,
  uid: string,
  onProgress: (progress: VolunteerSeriesProgress) => void = () => {},
): Promise<VolunteerSeriesPublishResult> {
  assertOperationalMutationsAllowed('Volunteer');
  const state = await getVolunteerSeriesState(seriesId);
  if (state.problem) throw new VolunteerSeriesReviewError(state.problem, seriesId);
  if (!state.planned) throw new Error('Nothing has been saved for this schedule yet.');
  if (state.missing.length) {
    throw new VolunteerSeriesIncompleteError(
      `${state.planned.length - state.missing.length} of ${state.planned.length} dates are saved. Nothing has been published. Choose Finish saving before publishing.`,
      seriesId,
      'save',
      state.planned.length - state.missing.length,
      state.planned.length,
    );
  }
  const result: VolunteerSeriesPublishResult = { total: state.drafts.length, published: 0, alreadyPublished: 0, leftAsIs: [] };
  onProgress({ phase: 'publish', done: 0, total: result.total, published: 0 });
  for (const [index, draft] of state.drafts.entries()) {
    const auditId = newAuditId();
    let outcome: SeriesPublishOutcome;
    let cause: unknown;
    try {
      outcome = await withSeriesFault('publish', index + 1, () => publishSeriesDraft(seriesId, draft.id, uid, auditId));
    } catch (error) {
      cause = error;
      outcome = await reconcileSeriesPublish(draft.id, auditId);
    }
    if (outcome === 'published') result.published += 1;
    else if (outcome === 'already-published') result.alreadyPublished += 1;
    else if (outcome === 'cancelled' || outcome === 'completed' || outcome === 'archived') {
      result.leftAsIs.push({ date: draft.startDate, status: outcome });
    } else {
      const when = formatDateWithWeekday(draft.startDate);
      const reason =
        outcome === 'unknown'
          ? `Whether ${when} was published could not be confirmed.`
          : outcome === 'failed'
            ? `${when} could not be published.`
            : `${when} is no longer part of this schedule.`;
      throw new VolunteerSeriesIncompleteError(
        `${result.published} of ${result.total} draft dates were published. ${reason} Choose Publish draft dates to check the schedule and publish the rest.`,
        seriesId,
        'publish',
        result.published,
        result.total,
        cause,
      );
    }
    onProgress({ phase: 'publish', done: index + 1, total: result.total, published: result.published });
  }
  return result;
}

export async function listOpportunityAuditsPage(
  opportunityId: string,
  pageSize = VOLUNTEER_QUERY_LIMITS.opportunityAudits,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerAuditRecord>> {
  const constraints: QueryConstraint[] = [
    where('opportunityId', '==', opportunityId),
    orderBy('at', 'desc'),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), AUDITS), ...constraints));
  return {
    items: snap.docs.map((row) => row.data() as VolunteerAuditRecord),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** First audit page only — use listOpportunityAuditsPage + Load More for older entries. */
export async function listOpportunityAudits(opportunityId: string): Promise<VolunteerAuditRecord[]> {
  const page = await listOpportunityAuditsPage(opportunityId);
  return page.items;
}

export async function listOpportunityRegistrationsPage(
  opportunityId: string,
  pageSize = VOLUNTEER_QUERY_LIMITS.opportunityRegistrations,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerRegistrationDoc>> {
  const constraints: QueryConstraint[] = [orderBy('uid', 'asc'), limit(pageSize)];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(
    query(collection(db(), OPPORTUNITIES, opportunityId, 'registrations'), ...constraints),
  );
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as VolunteerRegistrationRecord) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** First roster page only — use listOpportunityRegistrationsPage + Load More for the rest. */
export async function listOpportunityRegistrations(
  opportunityId: string,
): Promise<VolunteerRegistrationDoc[]> {
  const page = await listOpportunityRegistrationsPage(opportunityId);
  return page.items;
}

export async function getMyRegistration(
  opportunityId: string,
  uid: string,
): Promise<VolunteerRegistrationDoc | null> {
  const snap = await getDoc(doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid));
  if (!snap.exists()) return null;
  return { id: snap.id, ...(snap.data() as VolunteerRegistrationRecord) };
}

export async function listMyRegistrationsPage(
  uid: string,
  pageSize = VOLUNTEER_QUERY_LIMITS.myRegistrations,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerRegistrationDoc>> {
  const constraints: QueryConstraint[] = [
    where('uid', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collectionGroup(db(), 'registrations'), ...constraints));
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as VolunteerRegistrationRecord) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function enrichMyRegistrationRows(
  registrations: VolunteerRegistrationDoc[],
): Promise<Array<{ registration: VolunteerRegistrationDoc; opportunity: VolunteerOpportunityDoc | null }>> {
  const results: Array<{ registration: VolunteerRegistrationDoc; opportunity: VolunteerOpportunityDoc | null }> =
    [];
  for (const registration of registrations) {
    const opportunity = await getVolunteerOpportunity(registration.opportunityId);
    results.push({ registration, opportunity });
  }
  return results;
}

/** First My Commitments page only — use listMyRegistrationsPage + Load More for older rows. */
export async function listMyRegistrations(uid: string): Promise<
  Array<{ registration: VolunteerRegistrationDoc; opportunity: VolunteerOpportunityDoc | null }>
> {
  const page = await listMyRegistrationsPage(uid);
  return enrichMyRegistrationRows(page.items);
}

/**
 * Atomic signup: creates/reactivates registrations/{uid} for one role and bumps that role's and the
 * opportunity's confirmed counts together. One registration per account, so a repeated or concurrent
 * submission can never add a second place. A failed post-commit refresh never turns a committed write
 * into a thrown failure.
 *
 * `roleId` is the role the member reviewed (the general role's id on an opportunity without named
 * roles). If that role has since been removed, the sign-up is refused rather than counted in another
 * role.
 */
export async function registerForOpportunity(
  opportunityId: string,
  uid: string,
  displayName: string,
  roleId: string,
): Promise<VolunteerCommitResult<VolunteerRegistrationDoc>> {
  assertOperationalMutationsAllowed('Volunteer');
  const safeName = displayName.trim().slice(0, 120) || 'Member';
  const opportunityRef = doc(db(), OPPORTUNITIES, opportunityId);
  const registrationRef = doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid);
  const auditId = newAuditId();
  const auditRef = doc(db(), AUDITS, auditId);
  const invitationRef = doc(db(), VOLUNTEER_INVITATIONS_COLLECTION, invitationIdFor(opportunityId, uid));
  let preservedCreatedAt: unknown = serverTimestamp();
  let storedRoleId: string | null = null;

  await runTransaction(db(), async (tx) => {
    const opportunitySnap = await tx.get(opportunityRef);
    if (!opportunitySnap.exists()) throw new Error('Opportunity not found');
    const opportunity = opportunitySnap.data() as VolunteerOpportunityRecord;
    if (opportunity.status !== 'open') {
      throw new Error(opportunity.status === 'filled' ? 'Opportunity filled' : 'This opportunity is not open for registration.');
    }
    if (isOpportunityOver(opportunity)) {
      throw new Error('This opportunity has already ended.');
    }

    const registrationSnap = await tx.get(registrationRef);
    if (registrationSnap.exists()) {
      const existing = registrationSnap.data() as VolunteerRegistrationRecord;
      if (existing.status === 'confirmed') {
        throw new Error("You're already signed up for this opportunity.");
      }
      preservedCreatedAt = existing.createdAt;
    }
    // An invitation to this date records the sign-up in the same write, unless the group that sent it
    // no longer sponsors the date. It never chose the role, reserved the place or decided anything:
    // the checks below are the same with or without one.
    const invitationSnap = await tx.get(invitationRef);
    const invitation = invitationSnap.exists() ? (invitationSnap.data() as VolunteerInvitationRecord) : null;

    if (opportunity.confirmedCount >= opportunity.volunteersRequested) {
      throw new Error('Opportunity filled');
    }

    // Opportunities saved before roles keep their single general role implicit (no `roles` map).
    if (!roleId) throw new Error('Choose a role to sign up for.');
    const role = opportunityRoles(opportunity).find((item) => item.id === roleId);
    if (!role) throw new Error('That role is no longer offered. Reload the page and choose another.');
    if (role.full) throw new Error(`“${role.name}” is full. Choose another role.`);
    const hasRoles = Boolean(opportunity.roles);
    storedRoleId = hasRoles ? role.id : null;

    const nextCount = opportunity.confirmedCount + 1;
    const nextStatus = deriveCapacityStatus('open', nextCount, opportunity.volunteersRequested);
    const now = serverTimestamp();

    tx.set(registrationRef, {
      opportunityId,
      uid,
      status: 'confirmed',
      displayName: safeName,
      roleId: storedRoleId,
      lastAuditId: auditId,
      createdAt: preservedCreatedAt,
      updatedAt: now,
    } satisfies Omit<VolunteerRegistrationRecord, 'createdAt' | 'updatedAt'> & {
      createdAt: unknown;
      updatedAt: unknown;
    });

    tx.update(opportunityRef, {
      confirmedCount: nextCount,
      status: nextStatus,
      hasRegistrationHistory: true,
      updatedAt: now,
      ...(hasRoles ? { [`roleConfirmed.${role.id}`]: role.confirmed + 1 } : {}),
    });

    tx.set(auditRef, {
      opportunityId,
      action: 'register',
      at: now,
      byUid: uid,
      summary: `Registration confirmed for ${role.name} (${role.confirmed + 1}/${role.capacity}; ${nextCount}/${opportunity.volunteersRequested} overall).`,
      beforeStatus: opportunity.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'confirmed',
    });

    if (
      invitation &&
      (invitation.status === 'pending' || invitation.status === 'declined') &&
      invitationSponsorCurrent(invitation, opportunity)
    ) {
      tx.update(invitationRef, { status: 'registered', version: invitation.version + 1, updatedAt: now, respondedAt: now });
    }
  });

  const committed: VolunteerRegistrationDoc = {
    id: uid,
    opportunityId,
    uid,
    status: 'confirmed',
    displayName: safeName,
    roleId: storedRoleId,
    lastAuditId: auditId,
    createdAt: preservedCreatedAt,
    updatedAt: null,
  };

  return resolveAfterCommit(committed, () => getMyRegistration(opportunityId, uid));
}

export async function cancelOpportunityRegistration(
  opportunityId: string,
  uid: string,
): Promise<VolunteerCommitResult<VolunteerRegistrationDoc>> {
  assertOperationalMutationsAllowed('Volunteer');
  const opportunityRef = doc(db(), OPPORTUNITIES, opportunityId);
  const registrationRef = doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid);
  const auditId = newAuditId();
  const auditRef = doc(db(), AUDITS, auditId);
  let committed: VolunteerRegistrationDoc | null = null;

  await runTransaction(db(), async (tx) => {
    const opportunitySnap = await tx.get(opportunityRef);
    if (!opportunitySnap.exists()) throw new Error('Opportunity not found');
    const opportunity = opportunitySnap.data() as VolunteerOpportunityRecord;

    const registrationSnap = await tx.get(registrationRef);
    if (!registrationSnap.exists()) throw new Error('You are not registered for this opportunity.');
    const registration = registrationSnap.data() as VolunteerRegistrationRecord;
    if (registration.status !== 'confirmed') {
      throw new Error('Your registration is already cancelled.');
    }

    if (opportunity.status === 'completed' || opportunity.status === 'archived') {
      throw new Error('This opportunity can no longer be changed.');
    }

    // Releases the place in the role it was taken from. Registrations from before roles count in
    // the general role.
    const hasRoles = Boolean(opportunity.roles);
    const roleKey = registrationRoleId(registration);
    const role = opportunityRoles(opportunity).find((item) => item.id === (hasRoles ? roleKey : GENERAL_ROLE_ID));
    if (!role || role.confirmed < 1) {
      throw new Error('This registration could not be matched to a role. Ask an organizer for help.');
    }

    const nextCount = Math.max(0, opportunity.confirmedCount - 1);
    let nextStatus: OpportunityStatus = opportunity.status;
    if (opportunity.status === 'open' || opportunity.status === 'filled') {
      nextStatus = deriveCapacityStatus('open', nextCount, opportunity.volunteersRequested);
    }
    const now = serverTimestamp();

    tx.update(registrationRef, {
      status: 'cancelled',
      lastAuditId: auditId,
      updatedAt: now,
    });

    tx.update(opportunityRef, {
      confirmedCount: nextCount,
      status: nextStatus,
      updatedAt: now,
      ...(hasRoles ? { [`roleConfirmed.${role.id}`]: role.confirmed > 1 ? role.confirmed - 1 : deleteField() } : {}),
    });

    tx.set(auditRef, {
      opportunityId,
      action: 'cancel-registration',
      at: now,
      byUid: uid,
      summary: `Registration cancelled for ${role.name} (${role.confirmed - 1}/${role.capacity}; ${nextCount}/${opportunity.volunteersRequested} overall).`,
      beforeStatus: opportunity.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'cancelled',
    });

    committed = {
      id: uid,
      opportunityId,
      uid,
      status: 'cancelled',
      displayName: registration.displayName,
      roleId: registration.roleId ?? null,
      lastAuditId: auditId,
      createdAt: registration.createdAt,
      updatedAt: null,
    };
  });

  if (!committed) throw new Error('Cancellation did not commit.');
  return resolveAfterCommit(committed, () => getMyRegistration(opportunityId, uid));
}

/** @deprecated Prefer listUpcoming / listPast page helpers; kept for calendar merge defaults. */
export function publicBoardToday(): string {
  return todayEastern();
}
