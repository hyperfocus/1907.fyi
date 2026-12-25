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
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import {
  deleteObject,
  getBytes,
  listAll,
  ref as storageRef,
  uploadBytes,
  type FirebaseStorage,
} from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createLeader,
  fetchStagingPortrait,
  importLeaderRoster,
  listLeaderDrafts,
  listPublicLeaders,
  publishLeader,
  removeLeaderPortrait,
  removeOrphanedPortraits,
  replaceLeaderPerson,
  saveLeaderText,
  setLeaderPortrait,
  unpublishLeader,
} from '../../src/lib/firebase/leadership';
import { isStaleOrganizationRecordError, newOrganizationId } from '../../src/lib/firebase/organization';
import { LeaderPortraitTransferError, leadershipErrorMessage } from '../../src/lib/leadership/errors';
import {
  publicPortraitPath,
  stagingPortraitPath,
  type LeaderDraftRecord,
  type LeaderSlot,
} from '../../src/lib/leadership/model';

/**
 * Leadership directory: private drafts, the public projection and portrait storage. Fictional names
 * and emulator data only.
 */

const PROJECT_ID = 'demo-1907-fyi';
const firestoreRules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const storageRules = readFileSync(resolve(process.cwd(), 'storage.rules'), 'utf8');
const ADMIN = 'leader-admin';
const MEMBER = 'leader-member';
const PUBLISHER = 'leader-publisher';
const A = { uid: ADMIN };

const WEBP = new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [...'WEBPVP8 '].map((c) => c.charCodeAt(0)), Array(64).fill(1)));

let env: RulesTestEnvironment;

function profile(uid: string, role: string) {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

const as = (uid: string) => env.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore() as unknown as Firestore;
const anon = () => env.unauthenticatedContext().firestore() as unknown as Firestore;
const storageAs = (uid: string) => env.authenticatedContext(uid, { email: `${uid}@example.com` }).storage() as unknown as FirebaseStorage;
const anonStorage = () => env.unauthenticatedContext().storage() as unknown as FirebaseStorage;

async function seed(path: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore() as unknown as Firestore, path), data);
  });
}

async function read<T>(path: string): Promise<T | null> {
  let value: T | null = null;
  await env.withSecurityRulesDisabled(async (context) => {
    const snap = await getDoc(doc(context.firestore() as unknown as Firestore, path));
    value = snap.exists() ? (snap.data() as T) : null;
  });
  return value;
}

const draftOf = async (slot: LeaderSlot) => (await read<LeaderDraftRecord>(`organizationLeaders/${slot}`))!;

async function enable() {
  await seed('organizationSettings/control', { enabled: true });
}

async function upload(storage: FirebaseStorage, path: string, bytes: Uint8Array = WEBP, contentType = 'image/webp') {
  return uploadBytes(storageRef(storage, path), bytes, { contentType });
}

/** Uploads a staging portrait and attaches it to the draft, as the administrator screen does. */
async function attachPortrait(slot: LeaderSlot, portraitId: string) {
  const draft = await draftOf(slot);
  await upload(storageAs(ADMIN), stagingPortraitPath(slot, draft.personRef, portraitId, 'webp'));
  return setLeaderPortrait(as(ADMIN), A, slot, draft.version, {
    personRef: draft.personRef,
    portraitId,
    format: 'webp',
    alt: 'Portrait of the President',
    permission: true,
  });
}

/** A draft update written directly, so only the rules decide. */
async function rawDraftUpdate(db: Firestore, actor: string, slot: LeaderSlot, patch: Record<string, unknown>, reasonCode = 'correction') {
  const before = await draftOf(slot);
  const auditId = newOrganizationId('oa');
  const batch = writeBatch(db);
  batch.set(doc(db, 'organizationAudits', auditId), {
    action: 'update',
    targetType: 'leader',
    targetId: slot,
    groupId: null,
    byUid: actor,
    at: serverTimestamp(),
    beforeVersion: before.version,
    afterVersion: before.version + 1,
    beforeStatus: null,
    afterStatus: null,
    changedFields: Object.keys(patch),
    reasonCode,
  });
  batch.set(doc(db, 'organizationLeaders', slot), {
    ...before,
    ...patch,
    version: before.version + 1,
    lastAuditId: auditId,
    updatedAt: serverTimestamp(),
  });
  return batch.commit();
}

describe('leadership directory rules', () => {
  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: firestoreRules },
      storage: { rules: storageRules },
    });
  }, 60_000);

  afterAll(async () => {
    await env.cleanup();
  });

  beforeEach(async () => {
    await env.clearFirestore();
    await env.clearStorage();
    await seed(`users/${ADMIN}`, profile(ADMIN, 'administrator'));
    await seed(`users/${MEMBER}`, profile(MEMBER, 'member'));
    await seed(`users/${PUBLISHER}`, profile(PUBLISHER, 'event-publisher'));
  });

  describe('drafts', () => {
    it('refuses every write until the organization release control is on', async () => {
      await assertFails(createLeader(as(ADMIN), A, 'president', { displayName: 'Pat Example', bio: {} }));
      await seed('organizationSettings/control', { enabled: false });
      await assertFails(createLeader(as(ADMIN), A, 'president', { displayName: 'Pat Example', bio: {} }));
      await enable();
      await assertSucceeds(createLeader(as(ADMIN), A, 'president', { displayName: 'Pat Example', bio: {} }));
    });

    it('lets only administrators write or read drafts and audits', async () => {
      await enable();
      for (const uid of [MEMBER, PUBLISHER]) {
        await assertFails(createLeader(as(uid), { uid }, 'president', { displayName: 'Pat Example', bio: {} }));
      }
      await createLeader(as(ADMIN), A, 'president', { displayName: 'Pat Example', bio: { service: 'Trustee, 2021.' } });
      const draft = await draftOf('president');
      for (const db of [anon(), as(MEMBER), as(PUBLISHER)]) {
        await assertFails(getDoc(doc(db, 'organizationLeaders', 'president')));
        await assertFails(getDocs(collection(db, 'organizationLeaders')));
        await assertFails(getDoc(doc(db, 'organizationAudits', draft.lastAuditId)));
      }
      expect((await listLeaderDrafts(as(ADMIN))).get('president')?.displayName).toBe('Pat Example');
    });

    it('records one leader audit per change, with field names only', async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'treasurer', { displayName: 'Pat Example', bio: {} });
      let draft = await draftOf('treasurer');
      const created = await read<Record<string, unknown>>(`organizationAudits/${draft.lastAuditId}`);
      expect(created).toMatchObject({ action: 'create', targetType: 'leader', targetId: 'treasurer', groupId: null, reasonCode: 'initial-record' });
      await saveLeaderText(as(ADMIN), A, 'treasurer', draft.version, { displayName: 'Pat Example', bio: { community: 'Food bank volunteer.' } });
      draft = await draftOf('treasurer');
      const updated = await read<Record<string, unknown>>(`organizationAudits/${draft.lastAuditId}`);
      expect(updated).toMatchObject({ action: 'update', beforeVersion: 1, afterVersion: 2, changedFields: ['community'] });
      expect(JSON.stringify(updated)).not.toContain('Food bank');
    });

    it('rejects stale versions, unpaired writes, unknown seats and extra fields', async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'chaplain', { displayName: 'Pat Example', bio: {} });
      const stale = saveLeaderText(as(ADMIN), A, 'chaplain', 7, { displayName: 'Pat Other', bio: {} });
      await expect(stale).rejects.toSatisfy(isStaleOrganizationRecordError);
      const draft = await draftOf('chaplain');
      await assertFails(setDoc(doc(as(ADMIN), 'organizationLeaders', 'chaplain'), { ...draft, displayName: 'Unaudited', version: 2 }));
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'chaplain', { email: 'x@example.com' }));
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'chaplain', { displayName: '' }));
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'chaplain', { service: 'x'.repeat(501) }));
      await assertFails(seedlessCreate('sergeant-at-arms'));
      await assertFails(deleteDoc(doc(as(ADMIN), 'organizationLeaders', 'chaplain')));
    });

    async function seedlessCreate(slot: string) {
      const db = as(ADMIN);
      const auditId = newOrganizationId('oa');
      const batch = writeBatch(db);
      batch.set(doc(db, 'organizationAudits', auditId), {
        action: 'create', targetType: 'leader', targetId: slot, groupId: null, byUid: ADMIN, at: serverTimestamp(),
        beforeVersion: null, afterVersion: 1, beforeStatus: null, afterStatus: 'unpublished', changedFields: [], reasonCode: 'initial-record',
      });
      batch.set(doc(db, 'organizationLeaders', slot), {
        slot, personRef: 'p_abcdefgh1234', displayName: 'Pat Example', service: null, recognition: null, professional: null,
        community: null, civic: null, portraitId: null, portraitFormat: null, portraitAlt: null, portraitPermission: false,
        publishedVersion: null, version: 1, lastAuditId: auditId, updatedAt: serverTimestamp(),
      });
      return batch.commit();
    }

    it('imports the reviewed roster as unpublished drafts and leaves existing seats alone', async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'president', { displayName: 'Already Here', bio: {} });
      const created = await importLeaderRoster(as(ADMIN), A, [
        { slot: 'president', displayName: 'Pat Example', bio: {} },
        { slot: 'trustee-a', displayName: 'Sam Example', bio: { service: 'Trustee since 2023.' } },
      ]);
      expect(created).toEqual(['trustee-a']);
      expect((await draftOf('president')).displayName).toBe('Already Here');
      expect(await draftOf('trustee-a')).toMatchObject({ displayName: 'Sam Example', service: 'Trustee since 2023.', publishedVersion: null });
      expect(await listPublicLeaders(anon())).toEqual([]);
    });

    it('needs a description and display permission before a photo is attached', async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'president', { displayName: 'Pat Example', bio: {} });
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'president', { portraitId: 'abcdefghijkl', portraitFormat: 'webp', portraitAlt: 'Portrait', portraitPermission: false }));
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'president', { portraitId: 'abcdefghijkl', portraitFormat: 'webp', portraitAlt: null, portraitPermission: true }));
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'president', { portraitId: 'abcdefghijkl', portraitFormat: 'svg', portraitAlt: 'Portrait', portraitPermission: true }));
      await assertSucceeds(rawDraftUpdate(as(ADMIN), ADMIN, 'president', { portraitId: 'abcdefghijkl', portraitFormat: 'webp', portraitAlt: 'Portrait', portraitPermission: true }));
    });
  });

  describe('publication', () => {
    beforeEach(async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'president', { displayName: 'Pat Example', bio: { service: 'Trustee, 2021.' } });
    });

    it('publishes an exact public copy that anyone can read, with no private fields', async () => {
      expect(await listPublicLeaders(anon())).toEqual([]);
      await publishLeader(as(ADMIN), null, A, 'president', 1);
      const [entry] = await listPublicLeaders(anon());
      expect(entry).toEqual({
        slot: 'president', displayName: 'Pat Example', service: 'Trustee, 2021.', recognition: null, professional: null,
        community: null, civic: null, portraitPath: null, portraitAlt: null,
      });
      const raw = await read<Record<string, unknown>>('organizationPublicLeaders/president');
      expect(Object.keys(raw!).sort()).toEqual(
        ['civic', 'community', 'displayName', 'portraitAlt', 'portraitPath', 'professional', 'recognition', 'service', 'slot'].sort(),
      );
      await assertSucceeds(getDoc(doc(anon(), 'organizationPublicLeaders', 'president')));
      expect(await draftOf('president')).toMatchObject({ version: 2, publishedVersion: 2 });
    });

    it('keeps edits private until they are published again', async () => {
      await publishLeader(as(ADMIN), null, A, 'president', 1);
      await saveLeaderText(as(ADMIN), A, 'president', 2, { displayName: 'Pat Example', bio: { service: 'Corrected service.' } });
      expect((await listPublicLeaders(anon()))[0]?.service).toBe('Trustee, 2021.');
      expect(await draftOf('president')).toMatchObject({ version: 3, publishedVersion: 2 });
      await publishLeader(as(ADMIN), null, A, 'president', 3);
      expect((await listPublicLeaders(anon()))[0]?.service).toBe('Corrected service.');
    });

    it('refuses public records that do not match the published draft', async () => {
      const forged = {
        slot: 'president', displayName: 'Someone Else', service: null, recognition: null, professional: null, community: null,
        civic: null, portraitPath: null, portraitAlt: null,
      };
      await assertFails(setDoc(doc(as(ADMIN), 'organizationPublicLeaders', 'president'), forged));
      await publishLeader(as(ADMIN), null, A, 'president', 1);
      await assertFails(setDoc(doc(as(ADMIN), 'organizationPublicLeaders', 'president'), forged));
      for (const db of [anon(), as(MEMBER), as(PUBLISHER)]) {
        await assertFails(setDoc(doc(db, 'organizationPublicLeaders', 'president'), forged));
        await assertFails(deleteDoc(doc(db, 'organizationPublicLeaders', 'president')));
      }
      await assertFails(deleteDoc(doc(as(ADMIN), 'organizationPublicLeaders', 'president')));
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'president', { displayName: 'Changed Name', publishedVersion: 3 }));
    });

    it('unpublishes by removing the public record and keeping the draft', async () => {
      await publishLeader(as(ADMIN), null, A, 'president', 1);
      await unpublishLeader(as(ADMIN), A, 'president', 2);
      expect(await listPublicLeaders(anon())).toEqual([]);
      expect(await draftOf('president')).toMatchObject({ displayName: 'Pat Example', publishedVersion: null, version: 3 });
    });
  });

  describe('replacing a person', () => {
    beforeEach(async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'president', {
        displayName: 'Pat Example',
        bio: { service: 'Trustee, 2021.', professional: 'Retired teacher.' },
      });
    });

    it('starts the new person with no biography or photo and unpublishes the predecessor', async () => {
      await attachPortrait('president', 'oldportrait0001');
      let draft = await draftOf('president');
      await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'president', draft.version);
      draft = await draftOf('president');
      const oldPerson = draft.personRef;
      const oldPublic = publicPortraitPath('president', oldPerson, 'oldportrait0001', 'webp');
      await assertSucceeds(getBytes(storageRef(anonStorage(), oldPublic)));

      const result = await replaceLeaderPerson(as(ADMIN), A, 'president', draft.version, { displayName: 'Robin Sample', bio: {} });
      draft = await draftOf('president');
      expect(draft).toMatchObject({
        displayName: 'Robin Sample', service: null, professional: null, portraitId: null, portraitAlt: null,
        portraitPermission: false, publishedVersion: null,
      });
      expect(draft.personRef).not.toBe(oldPerson);
      expect(await listPublicLeaders(anon())).toEqual([]);
      expect((await read<Record<string, unknown>>(`organizationAudits/${draft.lastAuditId}`))?.reasonCode).toBe('term-change');

      await assertFails(getBytes(storageRef(anonStorage(), oldPublic)));
      expect(await removeOrphanedPortraits(storageAs(ADMIN), result.orphanedPaths)).toBe(2);

      await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'president', draft.version);
      expect((await listPublicLeaders(anon()))[0]).toMatchObject({ displayName: 'Robin Sample', service: null, portraitPath: null });
    });

    it('refuses a person change that keeps the predecessor’s biography or photo', async () => {
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'president', { personRef: 'p_newperson123', displayName: 'Robin Sample' }, 'term-change'));
      await assertSucceeds(
        rawDraftUpdate(as(ADMIN), ADMIN, 'president', { personRef: 'p_newperson123', displayName: 'Robin Sample', service: null, professional: null }, 'term-change'),
      );
      await attachPortrait('president', 'portraitabc123');
      await assertFails(rawDraftUpdate(as(ADMIN), ADMIN, 'president', { personRef: 'p_thirdperson1', displayName: 'Lee Sample' }, 'term-change'));
    });

    it('will not attach a photo uploaded for the previous person', async () => {
      const before = await draftOf('president');
      await upload(storageAs(ADMIN), stagingPortraitPath('president', before.personRef, 'stalephoto0001', 'webp'));
      await replaceLeaderPerson(as(ADMIN), A, 'president', before.version, { displayName: 'Robin Sample', bio: {} });
      const after = await draftOf('president');
      const attempt = setLeaderPortrait(as(ADMIN), A, 'president', after.version, {
        personRef: before.personRef, portraitId: 'stalephoto0001', format: 'webp', alt: 'Portrait', permission: true,
      });
      await expect(attempt).rejects.toSatisfy(isStaleOrganizationRecordError);
      await assertFails(upload(storageAs(ADMIN), stagingPortraitPath('president', before.personRef, 'stalephoto0002', 'webp')));
    });
  });

  describe('portrait storage', () => {
    let personRef: string;

    beforeEach(async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'president', { displayName: 'Pat Example', bio: {} });
      personRef = (await draftOf('president')).personRef;
    });

    it('accepts processed WebP and JPEG uploads from administrators only', async () => {
      await assertSucceeds(upload(storageAs(ADMIN), stagingPortraitPath('president', personRef, 'goodphoto0001', 'webp')));
      await assertSucceeds(upload(storageAs(ADMIN), stagingPortraitPath('president', personRef, 'goodphoto0002', 'jpeg'), WEBP, 'image/jpeg'));
      const path = stagingPortraitPath('president', personRef, 'goodphoto0003', 'webp');
      await assertFails(upload(storageAs(MEMBER), path));
      await assertFails(upload(storageAs(PUBLISHER), path));
      await assertFails(upload(anonStorage(), path));
    });

    it('rejects SVG, other types, mismatched extensions, oversized files and unknown paths', async () => {
      const base = `leadershipPortraits/staging/president/${personRef}`;
      await assertFails(upload(storageAs(ADMIN), `${base}/vectorimage01.svg`, WEBP, 'image/svg+xml'));
      await assertFails(upload(storageAs(ADMIN), `${base}/vectorimage01.webp`, WEBP, 'image/svg+xml'));
      await assertFails(upload(storageAs(ADMIN), `${base}/textfile00001.webp`, WEBP, 'text/plain'));
      await assertFails(upload(storageAs(ADMIN), `${base}/mismatched001.jpg`, WEBP, 'image/webp'));
      await assertFails(upload(storageAs(ADMIN), `${base}/pngoriginal1.png`, WEBP, 'image/png'));
      await assertFails(upload(storageAs(ADMIN), `${base}/toolarge00001.webp`, new Uint8Array(1024 * 1024 + 1), 'image/webp'));
      await assertFails(upload(storageAs(ADMIN), `${base}/short.webp`));
      await assertFails(upload(storageAs(ADMIN), stagingPortraitPath('president', 'p_notthisperson', 'goodphoto0001', 'webp')));
      await assertFails(upload(storageAs(ADMIN), stagingPortraitPath('trustee-c', personRef, 'goodphoto0001', 'webp')));
      await assertFails(upload(storageAs(ADMIN), 'anything/else.webp'));
    });

    it('keeps staging private, lists nothing, and refuses direct public uploads', async () => {
      const staging = stagingPortraitPath('president', personRef, 'privatephoto1', 'webp');
      await upload(storageAs(ADMIN), staging);
      await assertSucceeds(getBytes(storageRef(storageAs(ADMIN), staging)));
      await assertFails(getBytes(storageRef(anonStorage(), staging)));
      await assertFails(getBytes(storageRef(storageAs(MEMBER), staging)));
      for (const storage of [anonStorage(), storageAs(MEMBER), storageAs(ADMIN)]) {
        await assertFails(listAll(storageRef(storage, 'leadershipPortraits/staging/president')));
        await assertFails(listAll(storageRef(storage, 'leadershipPortraits/public/president')));
      }
      await assertFails(upload(storageAs(ADMIN), publicPortraitPath('president', personRef, 'privatephoto1', 'webp')));
    });

    it('gives the ChatGPT connector principal no Storage access, even with an administrator profile', async () => {
      // Worst case: a profile exists at the synthetic uid with the administrator role.
      await seed(`users/mcp_${ADMIN}`, profile(`mcp_${ADMIN}`, 'administrator'));
      const mcpStorage = env
        .authenticatedContext(`mcp_${ADMIN}`, {
          email: `${ADMIN}@example.com`,
          firebase: { sign_in_provider: 'custom' },
          mcp: { uid: ADMIN, grant: 'grant-1', scopes: ['calendar.read', 'calendar.draft'] },
        } as never)
        .storage() as unknown as FirebaseStorage;
      const claimless = storageAs(`mcp_${ADMIN}`);

      const staging = stagingPortraitPath('president', personRef, 'mcpcheck00001', 'webp');
      for (const storage of [mcpStorage, claimless]) {
        await assertFails(upload(storage, staging));
      }
      await upload(storageAs(ADMIN), staging);
      for (const storage of [mcpStorage, claimless]) {
        await assertFails(getBytes(storageRef(storage, staging)));
        await assertFails(deleteObject(storageRef(storage, staging)));
      }

      await attachPortrait('president', 'mcpportrait01');
      const draft = await draftOf('president');
      await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'president', draft.version);
      const published = publicPortraitPath('president', draft.personRef, 'mcpportrait01', 'webp');
      await assertSucceeds(getBytes(storageRef(anonStorage(), published)));
      await assertFails(getBytes(storageRef(mcpStorage, published)));
      await assertFails(getBytes(storageRef(claimless, published)));
    });

    it('serves the public derivative only while it is published, and cleans up replaced photos', async () => {
      await attachPortrait('president', 'firstphoto001');
      let draft = await draftOf('president');
      const first = publicPortraitPath('president', personRef, 'firstphoto001', 'webp');
      await assertFails(getBytes(storageRef(anonStorage(), first)));
      await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'president', draft.version);
      expect((await listPublicLeaders(anon()))[0]?.portraitPath).toBe(first);
      await assertSucceeds(getBytes(storageRef(anonStorage(), first)));
      await assertFails(deleteObject(storageRef(storageAs(ADMIN), first)));
      await assertFails(deleteObject(storageRef(storageAs(ADMIN), stagingPortraitPath('president', personRef, 'firstphoto001', 'webp'))));

      const replaced = await attachPortrait('president', 'secondphoto01');
      expect(replaced.orphanedPaths).toEqual([stagingPortraitPath('president', personRef, 'firstphoto001', 'webp')]);
      expect(await removeOrphanedPortraits(storageAs(ADMIN), replaced.orphanedPaths)).toBe(1);
      await assertSucceeds(getBytes(storageRef(anonStorage(), first)));
      draft = await draftOf('president');
      const published = await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'president', draft.version);
      expect(published.orphanedPaths).toEqual([first]);
      await assertFails(getBytes(storageRef(anonStorage(), first)));
      expect(await removeOrphanedPortraits(storageAs(ADMIN), published.orphanedPaths)).toBe(1);
      await assertSucceeds(getBytes(storageRef(anonStorage(), publicPortraitPath('president', personRef, 'secondphoto01', 'webp'))));

      draft = await draftOf('president');
      const removed = await removeLeaderPortrait(as(ADMIN), A, 'president', draft.version);
      await removeOrphanedPortraits(storageAs(ADMIN), removed.orphanedPaths);
      draft = await draftOf('president');
      const cleared = await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'president', draft.version);
      expect((await listPublicLeaders(anon()))[0]).toMatchObject({ portraitPath: null, portraitAlt: null });
      expect(await removeOrphanedPortraits(storageAs(ADMIN), cleared.orphanedPaths)).toBe(1);
      await assertFails(getBytes(storageRef(anonStorage(), publicPortraitPath('president', personRef, 'secondphoto01', 'webp'))));
    });

    it('stops serving the photo when the entry is unpublished', async () => {
      await attachPortrait('president', 'unpubphoto001');
      let draft = await draftOf('president');
      await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'president', draft.version);
      draft = await draftOf('president');
      const result = await unpublishLeader(as(ADMIN), A, 'president', draft.version);
      const path = publicPortraitPath('president', personRef, 'unpubphoto001', 'webp');
      expect(result.orphanedPaths).toEqual([path]);
      await assertFails(getBytes(storageRef(anonStorage(), path)));
      expect(await removeOrphanedPortraits(storageAs(ADMIN), result.orphanedPaths)).toBe(1);
    });
  });

  describe('publishing a portrait for a seat already published without one', () => {
    beforeEach(async () => {
      await enable();
      await createLeader(as(ADMIN), A, 'administrator', { displayName: 'Sam Example', bio: { service: 'First version.' } });
      await publishLeader(as(ADMIN), null, A, 'administrator', 1);
      let draft = await draftOf('administrator');
      await saveLeaderText(as(ADMIN), A, 'administrator', draft.version, { displayName: 'Sam Example', bio: { service: 'Second version.' } });
      draft = await draftOf('administrator');
      await upload(storageAs(ADMIN), stagingPortraitPath('administrator', draft.personRef, 'adminphoto001', 'webp'));
      await setLeaderPortrait(as(ADMIN), A, 'administrator', draft.version, {
        personRef: draft.personRef,
        portraitId: 'adminphoto001',
        format: 'webp',
        alt: 'Portrait of the Administrator',
        permission: true,
      });
    });

    it('previews the staged photo, copies it, then publishes the text and photo together', async () => {
      const draft = await draftOf('administrator');
      const preview = await fetchStagingPortrait(storageAs(ADMIN), draft);
      expect(preview?.size).toBe(WEBP.byteLength);
      const steps: string[] = [];
      await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'administrator', draft.version, (step) => steps.push(step));
      expect(steps).toEqual(['checking', 'copying-photo', 'publishing']);
      const path = publicPortraitPath('administrator', draft.personRef, 'adminphoto001', 'webp');
      expect((await listPublicLeaders(anon()))[0]).toMatchObject({
        slot: 'administrator',
        service: 'Second version.',
        portraitPath: path,
        portraitAlt: 'Portrait of the Administrator',
      });
      expect((await getBytes(storageRef(anonStorage(), path))).byteLength).toBe(WEBP.byteLength);
      expect((await draftOf('administrator')).publishedVersion).toBe(draft.version + 1);
    });

    it('reports which photo step failed, with the Firebase code, and leaves the public page unchanged', async () => {
      const draft = await draftOf('administrator');
      await env.withSecurityRulesDisabled(async (context) => {
        const storage = context.storage() as unknown as FirebaseStorage;
        await deleteObject(storageRef(storage, stagingPortraitPath('administrator', draft.personRef, 'adminphoto001', 'webp')));
      });
      const failure = await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'administrator', draft.version).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(LeaderPortraitTransferError);
      expect(failure).toMatchObject({ step: 'staging-read', storageCode: 'storage/object-not-found' });
      expect(leadershipErrorMessage(failure)).toContain('Nothing was published');
      expect((await listPublicLeaders(anon()))[0]).toMatchObject({ service: 'First version.', portraitPath: null });
      expect(await draftOf('administrator')).toMatchObject({ version: draft.version, publishedVersion: draft.publishedVersion });
      await expect(fetchStagingPortrait(storageAs(ADMIN), draft)).rejects.toMatchObject({ step: 'preview', storageCode: 'storage/object-not-found' });
    });

    it('keeps unpublished seats off the public page while others publish with photos', async () => {
      await createLeader(as(ADMIN), A, 'social-quarters-manager', { displayName: 'Lee Example', bio: {} });
      const draft = await draftOf('administrator');
      await publishLeader(as(ADMIN), storageAs(ADMIN), A, 'administrator', draft.version);
      expect((await listPublicLeaders(anon())).map((leader) => leader.slot)).toEqual(['administrator']);
      expect((await draftOf('social-quarters-manager')).publishedVersion).toBeNull();
    });
  });
});
