import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { commitCalendarMutation } from '../../src/lib/events/calendar-store';
import { parseCalendarEventInput, toFirestorePayload } from '../../src/lib/events/validate';
import { registrationClosesAtDate } from '../../src/lib/volunteers/schedule';
import { commitVolunteerMutation } from '../../src/lib/volunteers/volunteer-store';
import { VOLUNTEER_TIMEZONE } from '../../src/lib/volunteers/types';

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const ORGANIZER = 'user-organizer';
const HASH = 'b'.repeat(64);

function profile(uid: string, role: string) {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

function opportunity(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Kitchen cleanup',
    description: 'Wash dishes after the Friday dinner.',
    kind: 'cleanup',
    origin: 'independent',
    startDate: '2027-03-19',
    endDate: null,
    timeKnown: false,
    startTime: null,
    endTime: null,
    location: 'Lodge kitchen',
    timezone: VOLUNTEER_TIMEZONE,
    skills: null,
    volunteersRequested: 4,
    confirmedCount: 0,
    status: 'draft',
    cancellationNotice: null,
    contactVisibility: 'none',
    contactLabel: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    groupId: null,
    serviceScope: 'lodge',
    details: null,
    roles: { general: { name: 'General volunteer', description: null, capacity: 4, order: 0 } },
    roleConfirmed: {},
    registrationClosesAt: Timestamp.fromDate(
      registrationClosesAtDate({
        startDate: '2027-03-19',
        endDate: null,
        timeKnown: false,
        endTime: null,
        timezone: VOLUNTEER_TIMEZONE,
      }),
    ),
    hasRegistrationHistory: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function calendarPayload() {
  return toFirestorePayload(
    parseCalendarEventInput({
      title: 'Pancake breakfast',
      description: 'Breakfast in the social quarters for members and guests.',
      category: 'social',
      origin: 'independent',
      startDate: '2027-03-06',
      endDate: null,
      timeKnown: true,
      startTime: '08:00',
      endTime: '11:00',
      location: 'Social quarters',
      timezone: 'America/New_York',
      repeats: 'none',
      repeatUntil: null,
      weekday: null,
      ordinalWeek: null,
      exceptionDates: [],
      status: 'draft',
      cancellationNotice: null,
      demonstration: false,
      sourceUrl: null,
      sourceType: null,
      verificationStatus: 'unverified',
      verifiedDate: null,
      groupId: null,
    }),
    { createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
  );
}

describe('MCP volunteer principal rules', () => {
  let testEnv: RulesTestEnvironment;

  const mcp = (scopes = ['volunteer.read', 'volunteer.draft'], member = ORGANIZER) =>
    testEnv
      .authenticatedContext(`mcp_${member}`, {
        firebase: { sign_in_provider: 'custom' },
        mcp: { uid: member, grant: 'grant-v', scopes },
      } as never)
      .firestore() as unknown as Firestore;

  async function seed(role = 'volunteer-organizer', control: Record<string, unknown> | null = { enabled: true, writesEnabled: true }) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, `users/${ORGANIZER}`), profile(ORGANIZER, role));
      await setDoc(doc(db, 'users/user-publisher'), profile('user-publisher', 'event-publisher'));
      if (control) await setDoc(doc(db, 'mcpSettings/control'), control);
    });
  }

  function createDraft(
    db: Firestore,
    opportunityId: string,
    data: Record<string, unknown> = opportunity(),
    options: {
      request?: boolean;
      confirmed?: boolean;
      facebook?: boolean;
      restrictedSourceUrl?: string | null;
      sourceNote?: string | null;
    } = {},
  ) {
    return commitVolunteerMutation(db, {
      opportunityId,
      payload: data,
      actorUid: ORGANIZER,
      action: 'create',
      summary: 'Volunteer draft created through ChatGPT.',
      afterStatus: 'draft',
      restrictedSourceUrl: options.restrictedSourceUrl !== undefined
        ? options.restrictedSourceUrl
        : options.facebook
          ? 'https://www.facebook.com/groups/example'
          : null,
      sourceNote: options.sourceNote ?? null,
      sourceReleaseConfirmed: options.confirmed === true,
      channel: { via: 'mcp', previousAuditId: null },
      extend:
        options.request === false
          ? undefined
          : (batch) =>
              batch.set(doc(db, `mcpRequests/${opportunityId}`), {
                opportunityId,
                memberUid: ORGANIZER,
                grantId: 'grant-v',
                requestHash: HASH,
                kind: 'volunteer-create',
                createdAt: serverTimestamp(),
              }),
    });
  }

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('lets a volunteer organizer connection create a private draft with an audit and idempotency record', async () => {
    await seed();
    await assertSucceeds(createDraft(mcp(), 'mcpv-create'));
    const saved = await assertSucceeds(getDoc(doc(mcp(), 'volunteerOpportunities/mcpv-create')));
    expect(saved.data()?.status).toBe('draft');
    const priv = await assertSucceeds(getDoc(doc(mcp(), 'volunteerOpportunityPrivate/mcpv-create')));
    expect(priv.data()).toMatchObject({ createdByUid: ORGANIZER, lastAuditId: 'mcpv-create', sourceReleaseConfirmed: false });
  });

  it('lets a volunteer draft connection edit only a draft, from the latest audit', async () => {
    await seed();
    const db = mcp();
    await assertSucceeds(createDraft(db, 'mcpv-edit'));
    const current = (await getDoc(doc(db, 'volunteerOpportunities/mcpv-edit'))).data()!;
    const priv = (await getDoc(doc(db, 'volunteerOpportunityPrivate/mcpv-edit'))).data() as never;
    await assertSucceeds(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-edit',
        payload: { ...current, title: 'Kitchen cleanup updated', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Volunteer draft updated through ChatGPT.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: priv,
        auditId: 'mcpv-audit-2',
        channel: { via: 'mcp', previousAuditId: 'mcpv-edit' },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-audit-2'), {
            opportunityId: 'mcpv-edit',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          }),
      }),
    );
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-edit',
        payload: { ...current, title: 'Stale edit', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Stale volunteer draft edit.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: priv,
        auditId: 'mcpv-audit-stale',
        channel: { via: 'mcp', previousAuditId: 'mcpv-edit' },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-audit-stale'), {
            opportunityId: 'mcpv-edit',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          }),
      }),
    );
  });

  it('refuses calendar roles, missing scopes, publication, verification and a public Facebook source', async () => {
    await seed('event-publisher');
    await assertFails(createDraft(mcp(['volunteer.read', 'volunteer.draft'], 'user-publisher'), 'mcpv-publisher'));

    await seed();
    await assertFails(createDraft(mcp(['volunteer.read']), 'mcpv-read'));
    await assertFails(createDraft(mcp(), 'mcpv-open', opportunity({ status: 'open' })));
    await assertFails(createDraft(mcp(), 'mcpv-verified', opportunity({ verificationStatus: 'verified', verifiedDate: '2027-03-01' })));
    await assertFails(createDraft(mcp(), 'mcpv-dated', opportunity({ verificationStatus: 'unverified', verifiedDate: '2027-03-01' })));
    await assertFails(createDraft(mcp(), 'mcpv-facebook', opportunity({ sourceUrl: 'https://www.facebook.com/groups/example' })));
    await assertFails(createDraft(mcp(), 'mcpv-facebook-case', opportunity({ sourceUrl: 'https://M.FACEBOOK.COM/groups/example' })));
    await assertFails(createDraft(mcp(), 'mcpv-facebook-nested', opportunity({ sourceUrl: 'https://l.m.facebook.com/groups/example' })));
    await assertFails(createDraft(mcp(), 'mcpv-confirm', opportunity(), { confirmed: true }));
    await assertFails(createDraft(mcp(), 'mcpv-norequest', opportunity(), { request: false }));
    await assertFails(createDraft(mcp(), 'mcpv-restricted-other', opportunity(), { restrictedSourceUrl: 'https://lodge.example/notice' }));
  });

  it('requires a newly created matching idempotency record and refuses reused request records', async () => {
    await seed();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'mcpRequests/mcpv-reuse-calendar'), {
        eventId: 'mcpv-reuse-calendar',
        memberUid: ORGANIZER,
        grantId: 'grant-v',
        requestHash: HASH,
        createdAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'mcpRequests/mcpv-reuse-volunteer'), {
        opportunityId: 'mcpv-reuse-volunteer',
        memberUid: ORGANIZER,
        grantId: 'grant-v',
        requestHash: HASH,
        kind: 'volunteer-create',
        createdAt: Timestamp.now(),
      });
    });

    await assertFails(createDraft(mcp(), 'mcpv-reuse-calendar', opportunity(), { request: false }));
    await assertFails(createDraft(mcp(), 'mcpv-reuse-calendar'));
    await assertFails(createDraft(mcp(), 'mcpv-reuse-volunteer', opportunity(), { request: false }));
    await assertFails(createDraft(mcp(), 'mcpv-reuse-volunteer'));
    await assertSucceeds(createDraft(mcp(), 'mcpv-fresh-request'));

    const db = mcp();
    const current = (await getDoc(doc(db, 'volunteerOpportunities/mcpv-fresh-request'))).data()!;
    const priv = (await getDoc(doc(db, 'volunteerOpportunityPrivate/mcpv-fresh-request'))).data() as never;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'mcpRequests/mcpv-reuse-edit'), {
        eventId: 'mcpv-fresh-request',
        memberUid: ORGANIZER,
        grantId: 'grant-v',
        requestHash: HASH,
        kind: 'update',
        createdAt: Timestamp.now(),
      });
    });
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-fresh-request',
        payload: { ...current, title: 'Reused calendar request', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Tried to reuse a calendar request record.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: priv,
        auditId: 'mcpv-reuse-edit',
        channel: { via: 'mcp', previousAuditId: 'mcpv-fresh-request' },
      }),
    );
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-fresh-request',
        payload: { ...current, title: 'Reused create request', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Tried to reuse the create request record.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: priv,
        auditId: 'mcpv-fresh-request',
        channel: { via: 'mcp', previousAuditId: 'mcpv-fresh-request' },
      }),
    );

    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-mismatch-kind',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Volunteer draft created through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-mismatch-kind'), {
            opportunityId: 'mcpv-mismatch-kind',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          }),
      }),
    );
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-mismatch-id',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Volunteer draft created through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-mismatch-id'), {
            opportunityId: 'mcpv-other-opportunity',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-create',
            createdAt: serverTimestamp(),
          }),
      }),
    );
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-fresh-request',
        payload: { ...current, title: 'Update without a request record', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Tried to update without an idempotency record.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: priv,
        auditId: 'mcpv-missing-update-request',
        channel: { via: 'mcp', previousAuditId: 'mcpv-fresh-request' },
      }),
    );
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-fresh-request',
        payload: { ...current, title: 'Update with the wrong request', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Tried to update with a mismatched request record.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: priv,
        auditId: 'mcpv-mismatch-update-request',
        channel: { via: 'mcp', previousAuditId: 'mcpv-fresh-request' },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-mismatch-update-request'), {
            opportunityId: 'mcpv-other-opportunity',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          }),
      }),
    );
  });

  it('refuses an MCP audit whose status does not match the opportunity', async () => {
    await seed();
    const db = mcp();
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-status-mismatch',
        payload: opportunity({ status: 'open' }),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Volunteer draft created through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-status-mismatch'), {
            opportunityId: 'mcpv-status-mismatch',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-create',
            createdAt: serverTimestamp(),
          }),
      }),
    );
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-status-audit',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Volunteer draft created through ChatGPT.',
        afterStatus: 'open',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-status-audit'), {
            opportunityId: 'mcpv-status-audit',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-create',
            createdAt: serverTimestamp(),
          }),
      }),
    );

    const organizer = testEnv.authenticatedContext(ORGANIZER).firestore() as unknown as Firestore;
    await assertSucceeds(
      commitVolunteerMutation(organizer, {
        opportunityId: 'web-status-match',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Organizer saved a draft.',
        afterStatus: 'draft',
      }),
    );
    await assertFails(
      commitVolunteerMutation(organizer, {
        opportunityId: 'web-status-mismatch',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Organizer audit status did not match.',
        afterStatus: 'open',
      }),
    );

    await assertSucceeds(createDraft(db, 'mcpv-update-status'));
    const current = (await getDoc(doc(db, 'volunteerOpportunities/mcpv-update-status'))).data()!;
    const priv = (await getDoc(doc(db, 'volunteerOpportunityPrivate/mcpv-update-status'))).data() as never;
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-update-status',
        payload: { ...current, title: 'Kitchen cleanup updated', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Volunteer draft updated through ChatGPT.',
        beforeStatus: 'draft',
        afterStatus: 'open',
        existingPrivate: priv,
        auditId: 'mcpv-update-status-audit',
        channel: { via: 'mcp', previousAuditId: 'mcpv-update-status' },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-update-status-audit'), {
            opportunityId: 'mcpv-update-status',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          }),
      }),
    );
  });

  it('refuses verification dates and election material on MCP updates that bypass the tools', async () => {
    await seed();
    const db = mcp();
    await assertSucceeds(createDraft(db, 'mcpv-update-safe'));
    const current = (await getDoc(doc(db, 'volunteerOpportunities/mcpv-update-safe'))).data()!;
    const priv = (await getDoc(doc(db, 'volunteerOpportunityPrivate/mcpv-update-safe'))).data() as never;
    const update = (auditId: string, payload: Record<string, unknown>) =>
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-update-safe',
        payload: { ...current, ...payload, updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Direct MCP volunteer draft edit.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: priv,
        auditId,
        channel: { via: 'mcp', previousAuditId: 'mcpv-update-safe' },
        extend: (batch) =>
          batch.set(doc(db, `mcpRequests/${auditId}`), {
            opportunityId: 'mcpv-update-safe',
            memberUid: ORGANIZER,
            grantId: 'grant-v',
            requestHash: HASH,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          }),
      });
    await assertFails(update('mcpv-audit-dated', { verifiedDate: '2027-03-01' }));
    await assertFails(update('mcpv-audit-verified', { verificationStatus: 'verified', verifiedDate: '2027-03-01' }));
    await assertFails(update('mcpv-audit-election', { title: 'Candidate breakfast' }));
    await assertSucceeds(update('mcpv-audit-ok', { title: 'Kitchen cleanup updated' }));
  });

  it('refuses cross-resource request substitution even when the connection has both permissions', async () => {
    await seed('administrator');
    const db = mcp(['calendar.read', 'calendar.draft', 'volunteer.read', 'volunteer.draft']);
    const grantId = 'grant-v';

    await assertSucceeds(createDraft(db, 'mcpv-both-ok'));
    await assertSucceeds(
      commitCalendarMutation(db, {
        eventId: 'mcp-both-ok',
        payload: calendarPayload(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Created a draft through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcp-both-ok'), {
            eventId: 'mcp-both-ok',
            memberUid: ORGANIZER,
            grantId,
            requestHash: HASH,
            createdAt: serverTimestamp(),
          }),
      }),
    );

    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-cal-sub',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Volunteer draft created through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) => {
          batch.set(doc(db, 'calendarEventAudits/mcpv-cal-sub'), {
            eventId: 'mcpv-cal-sub',
            action: 'create',
            at: serverTimestamp(),
            byUid: ORGANIZER,
            summary: 'Created a draft through ChatGPT.',
            beforeStatus: null,
            afterStatus: 'draft',
            via: 'mcp',
            previousAuditId: null,
          });
          batch.set(doc(db, 'calendarEventPrivate/mcpv-cal-sub'), {
            eventId: 'mcpv-cal-sub',
            createdByUid: ORGANIZER,
            updatedByUid: ORGANIZER,
            lastAuditId: 'mcpv-cal-sub',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          batch.set(doc(db, 'calendarEvents/mcpv-cal-sub'), calendarPayload());
          batch.set(doc(db, 'mcpRequests/mcpv-cal-sub'), {
            eventId: 'mcpv-cal-sub',
            memberUid: ORGANIZER,
            grantId,
            requestHash: HASH,
            createdAt: serverTimestamp(),
          });
        },
      }),
    );

    await assertFails(
      commitCalendarMutation(db, {
        eventId: 'mcp-vol-sub',
        payload: calendarPayload(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Created a draft through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) => {
          batch.set(doc(db, 'volunteerAudits/mcp-vol-sub'), {
            opportunityId: 'mcp-vol-sub',
            action: 'create',
            at: serverTimestamp(),
            byUid: ORGANIZER,
            summary: 'Volunteer draft created through ChatGPT.',
            beforeStatus: null,
            afterStatus: 'draft',
            registrationUid: null,
            registrationStatus: null,
            via: 'mcp',
            previousAuditId: null,
          });
          batch.set(doc(db, 'volunteerOpportunityPrivate/mcp-vol-sub'), {
            opportunityId: 'mcp-vol-sub',
            createdByUid: ORGANIZER,
            updatedByUid: ORGANIZER,
            lastAuditId: 'mcp-vol-sub',
            organizerContactLabel: null,
            restrictedSourceUrl: null,
            restrictedSourceNote: null,
            sourceNote: null,
            sourceReleaseConfirmed: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          batch.set(doc(db, 'volunteerOpportunities/mcp-vol-sub'), opportunity());
          batch.set(doc(db, 'mcpRequests/mcp-vol-sub'), {
            opportunityId: 'mcp-vol-sub',
            memberUid: ORGANIZER,
            grantId,
            requestHash: HASH,
            kind: 'volunteer-create',
            createdAt: serverTimestamp(),
          });
        },
      }),
    );

    await assertSucceeds(createDraft(db, 'mcpv-upd-base'));
    await assertSucceeds(
      commitCalendarMutation(db, {
        eventId: 'mcp-upd-base',
        payload: calendarPayload(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Created a draft through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcp-upd-base'), {
            eventId: 'mcp-upd-base',
            memberUid: ORGANIZER,
            grantId,
            requestHash: HASH,
            createdAt: serverTimestamp(),
          }),
      }),
    );

    const volunteer = (await getDoc(doc(db, 'volunteerOpportunities/mcpv-upd-base'))).data()!;
    const volunteerPrivate = (await getDoc(doc(db, 'volunteerOpportunityPrivate/mcpv-upd-base'))).data()!;
    const event = (await getDoc(doc(db, 'calendarEvents/mcp-upd-base'))).data()!;
    const eventPrivate = (await getDoc(doc(db, 'calendarEventPrivate/mcp-upd-base'))).data()!;

    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-upd-base',
        payload: { ...volunteer, title: 'Kitchen cleanup updated', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Volunteer draft updated through ChatGPT.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: volunteerPrivate as never,
        auditId: 'mcpv-cal-upd-sub',
        channel: { via: 'mcp', previousAuditId: 'mcpv-upd-base' },
        extend: (batch) => {
          batch.set(doc(db, 'calendarEventAudits/mcpv-cal-upd-sub'), {
            eventId: 'mcp-upd-base',
            action: 'update',
            at: serverTimestamp(),
            byUid: ORGANIZER,
            summary: 'Updated a draft through ChatGPT.',
            beforeStatus: 'draft',
            afterStatus: 'draft',
            via: 'mcp',
            previousAuditId: 'mcp-upd-base',
          });
          batch.set(doc(db, 'calendarEventPrivate/mcp-upd-base'), {
            ...eventPrivate,
            updatedByUid: ORGANIZER,
            lastAuditId: 'mcpv-cal-upd-sub',
            updatedAt: serverTimestamp(),
          });
          batch.set(doc(db, 'calendarEvents/mcp-upd-base'), { ...event, title: 'Pancake breakfast updated', updatedAt: serverTimestamp() });
          batch.set(doc(db, 'mcpRequests/mcpv-cal-upd-sub'), {
            eventId: 'mcp-upd-base',
            memberUid: ORGANIZER,
            grantId,
            requestHash: HASH,
            kind: 'update',
            createdAt: serverTimestamp(),
          });
        },
      }),
    );

    await assertFails(
      commitCalendarMutation(db, {
        eventId: 'mcp-upd-base',
        payload: { ...event, title: 'Pancake breakfast updated', createdAt: event.createdAt, updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Updated a draft through ChatGPT.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
        existingPrivate: eventPrivate as never,
        auditId: 'mcp-vol-upd-sub',
        channel: { via: 'mcp', previousAuditId: 'mcp-upd-base' },
        extend: (batch) => {
          batch.set(doc(db, 'volunteerAudits/mcp-vol-upd-sub'), {
            opportunityId: 'mcpv-upd-base',
            action: 'update',
            at: serverTimestamp(),
            byUid: ORGANIZER,
            summary: 'Volunteer draft updated through ChatGPT.',
            beforeStatus: 'draft',
            afterStatus: 'draft',
            registrationUid: null,
            registrationStatus: null,
            via: 'mcp',
            previousAuditId: 'mcpv-upd-base',
          });
          batch.set(doc(db, 'volunteerOpportunityPrivate/mcpv-upd-base'), {
            ...volunteerPrivate,
            updatedByUid: ORGANIZER,
            lastAuditId: 'mcp-vol-upd-sub',
            updatedAt: serverTimestamp(),
          });
          batch.set(doc(db, 'volunteerOpportunities/mcpv-upd-base'), {
            ...volunteer,
            title: 'Kitchen cleanup updated',
            updatedAt: serverTimestamp(),
          });
          batch.set(doc(db, 'mcpRequests/mcp-vol-upd-sub'), {
            opportunityId: 'mcpv-upd-base',
            memberUid: ORGANIZER,
            grantId,
            requestHash: HASH,
            kind: 'volunteer-update',
            createdAt: serverTimestamp(),
          });
        },
      }),
    );

    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-wrong-grant',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Volunteer draft created through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-wrong-grant'), {
            opportunityId: 'mcpv-wrong-grant',
            memberUid: ORGANIZER,
            grantId: 'grant-other',
            requestHash: HASH,
            kind: 'volunteer-create',
            createdAt: serverTimestamp(),
          }),
      }),
    );
    await assertFails(
      commitVolunteerMutation(db, {
        opportunityId: 'mcpv-wrong-member',
        payload: opportunity(),
        actorUid: ORGANIZER,
        action: 'create',
        summary: 'Volunteer draft created through ChatGPT.',
        afterStatus: 'draft',
        channel: { via: 'mcp', previousAuditId: null },
        extend: (batch) =>
          batch.set(doc(db, 'mcpRequests/mcpv-wrong-member'), {
            opportunityId: 'mcpv-wrong-member',
            memberUid: 'someone-else',
            grantId,
            requestHash: HASH,
            kind: 'volunteer-create',
            createdAt: serverTimestamp(),
          }),
      }),
    );
  });

  it('refuses election material at the rules boundary', async () => {
    await seed();
    await assertFails(createDraft(mcp(), 'mcpv-election-title', opportunity({ title: 'Candidate breakfast' })));
    await assertFails(createDraft(mcp(), 'mcpv-election-body', opportunity({ description: 'Meet the slate before the ballot is cast.' })));
    await assertFails(createDraft(mcp(), 'mcpv-election-place', opportunity({ location: 'Nominations table' })));
    await assertFails(createDraft(mcp(), 'mcpv-election-note', opportunity(), { sourceNote: 'Election results posted after the meeting.' }));
    await assertSucceeds(createDraft(mcp(), 'mcpv-election-ok'));
  });

  it('keeps a restricted source private until an organizer confirms it', async () => {
    await seed();
    await assertSucceeds(createDraft(mcp(), 'mcpv-private', opportunity(), { facebook: true }));
    const organizer = testEnv.authenticatedContext(ORGANIZER).firestore() as unknown as Firestore;
    const current = (await getDoc(doc(organizer, 'volunteerOpportunities/mcpv-private'))).data()!;
    await assertFails(
      commitVolunteerMutation(organizer, {
        opportunityId: 'mcpv-private',
        payload: { ...current, status: 'open', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Published without confirming the restricted source.',
        beforeStatus: 'draft',
        afterStatus: 'open',
        existingPrivate: (await getDoc(doc(organizer, 'volunteerOpportunityPrivate/mcpv-private'))).data() as never,
        sourceReleaseConfirmed: false,
      }),
    );
    await assertSucceeds(
      commitVolunteerMutation(organizer, {
        opportunityId: 'mcpv-private',
        payload: { ...current, status: 'open', updatedAt: serverTimestamp() },
        actorUid: ORGANIZER,
        action: 'update',
        summary: 'Organizer confirmed the restricted source and published.',
        beforeStatus: 'draft',
        afterStatus: 'open',
        existingPrivate: (await getDoc(doc(organizer, 'volunteerOpportunityPrivate/mcpv-private'))).data() as never,
        sourceReleaseConfirmed: true,
      }),
    );
  });

  it('does not expose rosters, skills, attendance or calendar drafts to a volunteer connection', async () => {
    await seed();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'volunteerOpportunities/opp-public'), { status: 'open' });
      await setDoc(doc(db, 'volunteerOpportunities/opp-public/registrations/member-a'), { uid: 'member-a', status: 'confirmed' });
      await setDoc(doc(db, `users/${ORGANIZER}/volunteerSkills/profile`), { uid: ORGANIZER });
      await setDoc(doc(db, 'calendarEvents/evt-draft'), { status: 'draft' });
    });
    const reader = mcp(['volunteer.read']);
    await assertSucceeds(getDoc(doc(reader, 'volunteerOpportunities/opp-public')));
    await assertSucceeds(getDocs(query(collection(reader, 'volunteerOpportunities'), where('status', 'in', ['open', 'filled', 'cancelled', 'completed']))));
    await assertFails(getDoc(doc(reader, 'volunteerOpportunities/mcpv-missing')));
    await assertFails(getDocs(collection(reader, 'volunteerOpportunities')));
    await assertFails(getDoc(doc(mcp(), 'volunteerOpportunities/opp-public/registrations/member-a')));
    await assertFails(getDoc(doc(mcp(), `users/${ORGANIZER}/volunteerSkills/profile`)));
    await assertFails(getDoc(doc(mcp(), 'calendarEvents/evt-draft')));
    await assertFails(getDocs(collection(mcp(), 'calendarEvents')));
  });

  it('keeps volunteer audits and private lists closed to MCP, including registration audits', async () => {
    await seed();
    await assertSucceeds(createDraft(mcp(), 'mcpv-private-get'));
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'volunteerAudits/reg-audit'), {
        opportunityId: 'opp-public',
        action: 'register',
        at: Timestamp.now(),
        byUid: 'member-a',
        summary: 'Registered.',
        beforeStatus: 'open',
        afterStatus: 'open',
        registrationUid: 'member-a',
        registrationStatus: 'confirmed',
      });
    });
    const drafter = mcp();
    const organizer = testEnv.authenticatedContext(ORGANIZER).firestore() as unknown as Firestore;
    await assertSucceeds(getDoc(doc(drafter, 'volunteerOpportunityPrivate/mcpv-private-get')));
    await assertFails(getDocs(collection(drafter, 'volunteerOpportunityPrivate')));
    await assertFails(getDoc(doc(drafter, 'volunteerAudits/mcpv-private-get')));
    await assertFails(getDoc(doc(drafter, 'volunteerAudits/reg-audit')));
    await assertFails(getDocs(collection(drafter, 'volunteerAudits')));
    await assertSucceeds(getDocs(collection(organizer, 'volunteerOpportunityPrivate')));
    await assertSucceeds(getDoc(doc(organizer, 'volunteerAudits/mcpv-private-get')));
    await assertSucceeds(getDoc(doc(organizer, 'volunteerAudits/reg-audit')));
    await assertSucceeds(getDocs(collection(organizer, 'volunteerAudits')));
  });

  it('honours the kill switch and write switch', async () => {
    await seed('volunteer-organizer', { enabled: true, writesEnabled: false });
    await assertFails(createDraft(mcp(), 'mcpv-writes-off'));
    await assertSucceeds(getDoc(doc(mcp(['volunteer.read']), 'mcpSettings/control')));

    await seed('volunteer-organizer', { enabled: false, writesEnabled: false });
    await assertFails(getDoc(doc(mcp(['volunteer.read']), 'mcpSettings/control')));
  });
});
