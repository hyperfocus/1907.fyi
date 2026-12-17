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
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

function profile(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    uid: 'user-member',
    email: 'member@example.com',
    displayName: 'Member Example',
    photoURL: null,
    role: 'member',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('firestore security rules', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules },
    });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('allows a signed-in user to create only their own member profile', async () => {
    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    await assertSucceeds(setDoc(doc(db, 'users/user-member'), profile()));
  });

  it('denies creating a profile with an elevated role', async () => {
    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    await assertFails(setDoc(doc(db, 'users/user-member'), profile({ role: 'administrator' })));
  });

  it('denies creating a profile for another uid', async () => {
    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    await assertFails(
      setDoc(doc(db, 'users/other-user'), profile({ uid: 'other-user', email: 'member@example.com' })),
    );
  });

  it('denies self-service role elevation on update', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const ctx = testEnv.authenticatedContext('user-member', { email: 'member@example.com' });
    const db = ctx.firestore();
    const existing = profile();
    await assertFails(
      updateDoc(doc(db, 'users/user-member'), {
        role: 'administrator',
        updatedAt: Timestamp.now(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(db, 'users/user-member'), {
        displayName: 'Updated Name',
        updatedAt: Timestamp.now(),
      }),
    );
    expect(existing.role).toBe('member');
  });

  it('allows an administrator to change another user role', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-admin'), profile({
        uid: 'user-admin',
        email: 'admin@example.com',
        displayName: 'Admin',
        role: 'administrator',
      }));
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const ctx = testEnv.authenticatedContext('user-admin', { email: 'admin@example.com' });
    const db = ctx.firestore();
    await assertSucceeds(
      updateDoc(doc(db, 'users/user-member'), {
        role: 'event-publisher',
        updatedAt: Timestamp.now(),
      }),
    );
    await assertSucceeds(getDocs(collection(db, 'users')));
  });

  it('denies unauthenticated reads and unknown collections', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
      await setDoc(doc(db, 'secrets/alpha'), { value: true });
    });

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'users/user-member')));
    await assertFails(getDoc(doc(anon, 'secrets/alpha')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(getDoc(doc(member, 'secrets/alpha')));
    await assertFails(getDocs(collection(member, 'users')));
  });

  async function seedPublisher() {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users/user-publisher'),
        profile({
          uid: 'user-publisher',
          email: 'publisher@example.com',
          displayName: 'Publisher',
          role: 'event-publisher',
        }),
      );
    });
  }

  function commitEventBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    eventId: string,
    event: Record<string, unknown>,
    uid: string,
    auditId: string,
  ) {
    const now = Timestamp.now();
    // Single batch: rules enforce audit + private via getAfter/existsAfter.
    const batch = writeBatch(db);
    batch.set(doc(db, `calendarEventAudits/${auditId}`), {
      eventId,
      action: 'create',
      at: now,
      byUid: uid,
      summary: 'Created event.',
      beforeStatus: null,
      afterStatus: event.status ?? 'draft',
    });
    batch.set(doc(db, `calendarEventPrivate/${eventId}`), {
      eventId,
      createdByUid: uid,
      updatedByUid: uid,
      lastAuditId: auditId,
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(db, `calendarEvents/${eventId}`), event);
    return batch.commit();
  }

  it('lets publishers create drafts atomically with audits and keeps drafts private', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    await assertSucceeds(commitEventBatch(publisher, 'evt1', calendarEvent(), 'user-publisher', 'evt1'));

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'calendarEvents/evt1')));
    await assertFails(getDoc(doc(anon, 'calendarEventPrivate/evt1')));
    await assertFails(getDoc(doc(anon, 'calendarEventAudits/evt1')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(getDoc(doc(member, 'calendarEvents/evt1')));
  });

  it('rejects private metadata or public creates without a matching same-batch audit', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    const now = Timestamp.now();
    await assertFails(
      setDoc(doc(publisher, 'calendarEventPrivate/evt-orphan'), {
        eventId: 'evt-orphan',
        createdByUid: 'user-publisher',
        updatedByUid: 'user-publisher',
        lastAuditId: 'evt-orphan',
        createdAt: now,
        updatedAt: now,
      }),
    );
    await assertFails(setDoc(doc(publisher, 'calendarEvents/evt-no-audit'), calendarEvent()));
  });

  it('rejects orphan audit creation, standalone event updates, and reuse of previous audits', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    const now = Timestamp.now();

    await assertFails(
      setDoc(doc(publisher, 'calendarEventAudits/evt-orphan-audit'), {
        eventId: 'evt-orphan-audit',
        action: 'create',
        at: now,
        byUid: 'user-publisher',
        summary: 'Orphan audit.',
        beforeStatus: null,
        afterStatus: 'draft',
      }),
    );

    await assertSucceeds(commitEventBatch(publisher, 'evt-guard', calendarEvent(), 'user-publisher', 'evt-guard'));

    let eventData: Record<string, unknown> = {};
    let privateData: Record<string, unknown> = {};
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      eventData = (await getDoc(doc(db, 'calendarEvents/evt-guard'))).data() as Record<string, unknown>;
      privateData = (await getDoc(doc(db, 'calendarEventPrivate/evt-guard'))).data() as Record<string, unknown>;
      await setDoc(doc(db, 'calendarEventAudits/preexisting-audit'), {
        eventId: 'evt-guard',
        action: 'update',
        at: now,
        byUid: 'user-publisher',
        summary: 'Pre-seeded audit to attempt reuse.',
        beforeStatus: 'draft',
        afterStatus: 'draft',
      });
    });

    await assertFails(
      updateDoc(doc(publisher, 'calendarEvents/evt-guard'), {
        title: 'Standalone update without audit',
        updatedAt: Timestamp.now(),
      }),
    );

    // Point private+event at an audit that already exists (!exists fails) — no new audit write.
    const reuseBatch = writeBatch(publisher);
    reuseBatch.set(doc(publisher, 'calendarEventPrivate/evt-guard'), {
      ...privateData,
      lastAuditId: 'preexisting-audit',
      updatedByUid: 'user-publisher',
      updatedAt: Timestamp.now(),
    });
    reuseBatch.set(doc(publisher, 'calendarEvents/evt-guard'), {
      ...eventData,
      title: 'Reuse preexisting audit',
      updatedAt: Timestamp.now(),
    });
    await assertFails(reuseBatch.commit());
  });

  it('allows anonymous reads of published and cancelled events only and hides private metadata', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'calendarEvents/pub1'), calendarEvent({ status: 'published' }));
      await setDoc(
        doc(db, 'calendarEvents/can1'),
        calendarEvent({
          status: 'cancelled',
          cancellationNotice: 'Cancelled for weather.',
        }),
      );
      await setDoc(doc(db, 'calendarEvents/arch1'), calendarEvent({ status: 'archived' }));
      await setDoc(doc(db, 'calendarEventPrivate/pub1'), {
        eventId: 'pub1',
        createdByUid: 'user-publisher',
        updatedByUid: 'user-publisher',
        lastAuditId: 'x',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
    });

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anon, 'calendarEvents/pub1')));
    await assertSucceeds(getDoc(doc(anon, 'calendarEvents/can1')));
    await assertFails(getDoc(doc(anon, 'calendarEvents/arch1')));
    await assertFails(getDoc(doc(anon, 'calendarEventPrivate/pub1')));
  });

  it('denies members from writing events and keeps audits append-only', async () => {
    await seedPublisher();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-member'), profile());
    });

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(commitEventBatch(member, 'evt2', calendarEvent(), 'user-member', 'evt2'));

    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();
    await assertSucceeds(commitEventBatch(publisher, 'evt3', calendarEvent(), 'user-publisher', 'evt3'));
    await assertFails(
      updateDoc(doc(publisher, 'calendarEventAudits/evt3'), {
        summary: 'tamper',
      }),
    );
  });

  it('rejects publishing official events without source verification and rejects verified member-reported labels', async () => {
    await seedPublisher();
    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' }).firestore();

    await assertFails(
      commitEventBatch(
        publisher,
        'evt-official-bad',
        calendarEvent({
          status: 'published',
          sourceUrl: null,
          verificationStatus: 'unverified',
          verifiedDate: null,
        }),
        'user-publisher',
        'evt-official-bad',
      ),
    );

    await assertFails(
      commitEventBatch(
        publisher,
        'evt-member-verified',
        calendarEvent({
          origin: 'member-reported',
          category: 'social',
          verificationStatus: 'verified',
          sourceType: 'member-report',
          sourceUrl: 'https://example.com/member',
        }),
        'user-publisher',
        'evt-member-verified',
      ),
    );

    await assertSucceeds(
      commitEventBatch(
        publisher,
        'evt-official-ok',
        calendarEvent({ status: 'published' }),
        'user-publisher',
        'evt-official-ok',
      ),
    );
  });

  async function seedOrganizer() {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(
        doc(db, 'users/user-organizer'),
        profile({
          uid: 'user-organizer',
          email: 'organizer@example.com',
          displayName: 'Organizer',
          role: 'volunteer-organizer',
        }),
      );
      await setDoc(doc(db, 'users/user-member'), profile());
      await setDoc(
        doc(db, 'users/user-member-2'),
        profile({
          uid: 'user-member-2',
          email: 'member2@example.com',
          displayName: 'Member Two',
        }),
      );
    });
  }

  function commitOpportunityBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    opportunity: Record<string, unknown>,
    uid: string,
    auditId: string,
    organizerContactLabel: string | null = null,
  ) {
    const now = Timestamp.now();
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'create',
      at: now,
      byUid: uid,
      summary: 'Created opportunity.',
      beforeStatus: null,
      afterStatus: opportunity.status ?? 'draft',
      registrationUid: null,
      registrationStatus: null,
    });
    batch.set(doc(db, `volunteerOpportunityPrivate/${opportunityId}`), {
      opportunityId,
      createdByUid: uid,
      updatedByUid: uid,
      lastAuditId: auditId,
      hasRegistrationHistory: false,
      organizerContactLabel,
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), opportunity);
    return batch.commit();
  }

  function registerBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    uid: string,
    displayName: string,
    before: Record<string, unknown>,
    auditId: string,
    options: { markRegistrationHistory?: boolean } = {},
  ) {
    const now = Timestamp.now();
    const nextCount = Number(before.confirmedCount) + 1;
    const nextStatus = nextCount >= Number(before.volunteersRequested) ? 'filled' : 'open';
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}/registrations/${uid}`), {
      opportunityId,
      uid,
      status: 'confirmed',
      displayName,
      lastAuditId: auditId,
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), {
      ...before,
      confirmedCount: nextCount,
      status: nextStatus,
      updatedAt: now,
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'register',
      at: now,
      byUid: uid,
      summary: `Registration confirmed (${nextCount}/${before.volunteersRequested}).`,
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'confirmed',
    });
    // Members may flip hasRegistrationHistory false → true once; later signups omit this write.
    if (options.markRegistrationHistory !== false) {
      batch.update(doc(db, `volunteerOpportunityPrivate/${opportunityId}`), {
        hasRegistrationHistory: true,
        updatedAt: now,
      });
    }
    return batch.commit();
  }

  it('lets organizers create draft opportunities and keeps drafts private from anonymous users', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    await assertSucceeds(
      commitOpportunityBatch(organizer, 'vol1', volunteerOpportunity(), 'user-organizer', 'vol1'),
    );

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'volunteerOpportunities/vol1')));
    await assertFails(getDoc(doc(anon, 'volunteerOpportunityPrivate/vol1')));

    const publisher = testEnv.authenticatedContext('user-publisher', { email: 'publisher@example.com' });
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(context.firestore(), 'users/user-publisher'),
        profile({
          uid: 'user-publisher',
          email: 'publisher@example.com',
          role: 'event-publisher',
        }),
      );
    });
    await assertFails(
      commitOpportunityBatch(
        publisher.firestore(),
        'vol-pub',
        volunteerOpportunity(),
        'user-publisher',
        'vol-pub',
      ),
    );
  });

  it('allows anonymous reads of open opportunities and member registration with capacity enforcement', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 1, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-open', openOpp, 'user-organizer', 'vol-open'));

    const anon = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anon, 'volunteerOpportunities/vol-open')));
    await assertFails(getDocs(collection(anon, 'volunteerOpportunities/vol-open/registrations')));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertSucceeds(
      registerBatch(member, 'vol-open', 'user-member', 'Member Example', openOpp, 'reg-audit-1'),
    );

    const filled = await getDoc(doc(member, 'volunteerOpportunities/vol-open'));
    expect(filled.data()?.confirmedCount).toBe(1);
    expect(filled.data()?.status).toBe('filled');

    const member2 = testEnv.authenticatedContext('user-member-2', { email: 'member2@example.com' }).firestore();
    const afterFill = (await getDoc(doc(member2, 'volunteerOpportunities/vol-open'))).data() as Record<
      string,
      unknown
    >;
    await assertFails(
      registerBatch(member2, 'vol-open', 'user-member-2', 'Member Two', afterFill, 'reg-audit-2'),
    );

    await assertFails(getDoc(doc(member2, 'volunteerOpportunities/vol-open/registrations/user-member')));
    await assertSucceeds(getDoc(doc(member, 'volunteerOpportunities/vol-open/registrations/user-member')));
  });

  it('rejects direct confirmedCount manipulation without a registration write', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 2, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-guard', openOpp, 'user-organizer', 'vol-guard'));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(
      updateDoc(doc(member, 'volunteerOpportunities/vol-guard'), {
        confirmedCount: 2,
        status: 'filled',
        updatedAt: Timestamp.now(),
      }),
    );
  });

  it('rejects public contact labels with email or phone and keeps organizers-only labels private', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    await assertFails(
      commitOpportunityBatch(
        organizer,
        'vol-email',
        volunteerOpportunity({
          status: 'open',
          contactVisibility: 'public',
          contactLabel: 'reach me@example.com',
        }),
        'user-organizer',
        'vol-email',
      ),
    );
    await assertFails(
      commitOpportunityBatch(
        organizer,
        'vol-leak',
        volunteerOpportunity({
          status: 'open',
          contactVisibility: 'organizers-only',
          contactLabel: 'House Committee phone',
        }),
        'user-organizer',
        'vol-leak',
      ),
    );
    await assertSucceeds(
      commitOpportunityBatch(
        organizer,
        'vol-private-contact',
        volunteerOpportunity({
          status: 'open',
          contactVisibility: 'organizers-only',
          contactLabel: null,
        }),
        'user-organizer',
        'vol-private-contact',
        'Ask the House Committee',
      ),
    );
  });

  it('rejects registration capacity updates that omit the matching audit', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 2, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-audit', openOpp, 'user-organizer', 'vol-audit'));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    const now = Timestamp.now();
    const batch = writeBatch(member);
    batch.set(doc(member, 'volunteerOpportunities/vol-audit/registrations/user-member'), {
      opportunityId: 'vol-audit',
      uid: 'user-member',
      status: 'confirmed',
      displayName: 'Member',
      lastAuditId: 'missing-audit',
      createdAt: now,
      updatedAt: now,
    });
    batch.set(doc(member, 'volunteerOpportunities/vol-audit'), {
      ...openOpp,
      confirmedCount: 1,
      status: 'open',
      updatedAt: now,
    });
    await assertFails(batch.commit());
  });

  function updateOpportunityBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    uid: string,
    auditId: string,
  ) {
    const now = Timestamp.now();
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'update',
      at: now,
      byUid: uid,
      summary: 'Updated opportunity.',
      beforeStatus: before.status,
      afterStatus: after.status,
      registrationUid: null,
      registrationStatus: null,
    });
    batch.update(doc(db, `volunteerOpportunityPrivate/${opportunityId}`), {
      updatedByUid: uid,
      lastAuditId: auditId,
      updatedAt: now,
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), { ...after, updatedAt: now });
    return batch.commit();
  }

  function cancelRegistrationBatch(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any,
    opportunityId: string,
    uid: string,
    before: Record<string, unknown>,
    auditId: string,
  ) {
    const now = Timestamp.now();
    const nextCount = Number(before.confirmedCount) - 1;
    const nextStatus =
      before.status === 'cancelled'
        ? 'cancelled'
        : nextCount >= Number(before.volunteersRequested)
          ? 'filled'
          : 'open';
    const batch = writeBatch(db);
    batch.update(doc(db, `volunteerOpportunities/${opportunityId}/registrations/${uid}`), {
      status: 'cancelled',
      lastAuditId: auditId,
      updatedAt: now,
    });
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}`), {
      ...before,
      confirmedCount: nextCount,
      status: nextStatus,
      updatedAt: now,
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId,
      action: 'cancel-registration',
      at: now,
      byUid: uid,
      summary: `Registration cancelled (${nextCount}/${before.volunteersRequested}).`,
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'cancelled',
    });
    return batch.commit();
  }

  it('rejects invalid manager lifecycle transitions and unverified lodge-official opens', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const draft = volunteerOpportunity({ status: 'draft' });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-life', draft, 'user-organizer', 'vol-life'));

    await assertFails(
      updateOpportunityBatch(
        organizer,
        'vol-life',
        draft,
        { ...draft, status: 'completed' },
        'user-organizer',
        'vol-life-bad',
      ),
    );

    await assertFails(
      commitOpportunityBatch(
        organizer,
        'vol-official',
        volunteerOpportunity({
          status: 'open',
          origin: 'lodge-official',
          sourceUrl: null,
          verificationStatus: 'unverified',
          verifiedDate: null,
        }),
        'user-organizer',
        'vol-official',
      ),
    );

    await assertSucceeds(
      commitOpportunityBatch(
        organizer,
        'vol-official-ok',
        volunteerOpportunity({
          status: 'open',
          origin: 'lodge-official',
          sourceUrl: 'https://example.com/lodge-notice',
          sourceType: 'lodge-notice',
          verificationStatus: 'verified',
          verifiedDate: '2026-12-16',
        }),
        'user-organizer',
        'vol-official-ok',
      ),
    );
  });

  it('rejects registration after the opportunity end date and preserves cancelled status on cancel', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const expired = volunteerOpportunity({
      status: 'open',
      startDate: '2020-01-01',
      endDate: '2020-01-02',
      timeKnown: true,
      startTime: '09:00',
      endTime: '11:00',
      volunteersRequested: 2,
      confirmedCount: 0,
    });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-expired', expired, 'user-organizer', 'vol-expired'));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    await assertFails(registerBatch(member, 'vol-expired', 'user-member', 'Member Example', expired, 'reg-expired'));

    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 2, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-keep', openOpp, 'user-organizer', 'vol-keep'));
    await assertSucceeds(registerBatch(member, 'vol-keep', 'user-member', 'Member Example', openOpp, 'reg-keep-1'));

    const afterReg = {
      ...openOpp,
      confirmedCount: 1,
      status: 'open',
    };
    await assertSucceeds(
      updateOpportunityBatch(
        organizer,
        'vol-keep',
        afterReg,
        {
          ...afterReg,
          status: 'cancelled',
          cancellationNotice: 'Weather forced a postponement.',
        },
        'user-organizer',
        'vol-keep-cancel',
      ),
    );

    const cancelledOpp = {
      ...afterReg,
      status: 'cancelled',
      cancellationNotice: 'Weather forced a postponement.',
    };
    await assertSucceeds(
      cancelRegistrationBatch(member, 'vol-keep', 'user-member', cancelledOpp, 'reg-keep-cancel'),
    );
    const kept = await getDoc(doc(member, 'volunteerOpportunities/vol-keep'));
    expect(kept.data()?.status).toBe('cancelled');
    expect(kept.data()?.confirmedCount).toBe(0);
  });

  it('lets members query only their own registration collection group', async () => {
    await seedOrganizer();
    const organizer = testEnv.authenticatedContext('user-organizer', { email: 'organizer@example.com' }).firestore();
    const openOpp = volunteerOpportunity({ status: 'open', volunteersRequested: 3, confirmedCount: 0 });
    await assertSucceeds(commitOpportunityBatch(organizer, 'vol-cg', openOpp, 'user-organizer', 'vol-cg'));

    const member = testEnv.authenticatedContext('user-member', { email: 'member@example.com' }).firestore();
    const member2 = testEnv.authenticatedContext('user-member-2', { email: 'member2@example.com' }).firestore();
    await assertSucceeds(registerBatch(member, 'vol-cg', 'user-member', 'Member Example', openOpp, 'reg-cg-1'));
    const afterFirst = { ...openOpp, confirmedCount: 1, status: 'open' };
    await assertSucceeds(
      registerBatch(member2, 'vol-cg', 'user-member-2', 'Member Two', afterFirst, 'reg-cg-2', {
        markRegistrationHistory: false,
      }),
    );

    await assertSucceeds(
      getDocs(query(collectionGroup(member, 'registrations'), where('uid', '==', 'user-member'))),
    );
    await assertFails(
      getDocs(query(collectionGroup(member, 'registrations'), where('uid', '==', 'user-member-2'))),
    );
  });
});

function volunteerOpportunity(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    title: 'Kitchen setup',
    description: 'Help set tables before dinner service.',
    kind: 'preparation',
    origin: 'independent',
    startDate: '2027-03-15',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '18:00',
    location: 'Social Quarters',
    timezone: 'America/New_York',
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
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function calendarEvent(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    title: 'Membership meeting',
    description: 'Regular general membership meeting.',
    category: 'official',
    origin: 'lodge-official',
    startDate: '2027-01-12',
    endDate: null,
    timeKnown: true,
    startTime: '19:30',
    endTime: null,
    location: 'Lodge hall',
    timezone: 'America/New_York',
    repeats: 'none',
    repeatUntil: null,
    weekday: null,
    ordinalWeek: null,
    exceptionDates: [],
    status: 'draft',
    cancellationNotice: null,
    demonstration: false,
    sourceUrl: 'https://example.com/notice',
    sourceType: 'lodge-notice',
    verificationStatus: 'verified',
    verifiedDate: '2026-12-16',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

