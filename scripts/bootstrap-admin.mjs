#!/usr/bin/env node
/**
 * Promote an existing Auth user to administrator in Firestore.
 *
 * This is the secure bootstrap path. There is no self-service privilege elevation
 * in the browser. New Google accounts always create role "member".
 *
 * Authentication for this script:
 * - Emulators: set BOTH FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST
 * - Production: Application Default Credentials (`gcloud auth application-default login`)
 *   Do not use a permanent service-account JSON key file.
 *
 * Usage:
 *   node scripts/bootstrap-admin.mjs --email you@example.com --confirm --project fyi-7fa4a
 *   node scripts/bootstrap-admin.mjs --uid <firebase-uid> --confirm --project fyi-7fa4a
 *   node scripts/bootstrap-admin.mjs --email you@example.com --confirm --project demo-1907-fyi
 */

import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const PRODUCTION_PROJECT = 'fyi-7fa4a';

function usage(exitCode = 1) {
  console.error(`Usage:
  node scripts/bootstrap-admin.mjs --email <address> --confirm --project <projectId>
  node scripts/bootstrap-admin.mjs --uid <uid> --confirm --project <projectId>

--project is required.
  Production: --project ${PRODUCTION_PROJECT}
  Emulators:  --project demo-1907-fyi (or another demo-* id) with BOTH emulator hosts set

Environment for emulators (both required; mixing with production is rejected):
  FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
  FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
`);
  process.exit(exitCode);
}

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) return undefined;
  return value;
}

const email = argValue('--email');
const uidArg = argValue('--uid');
const projectId = argValue('--project');
const confirmed = process.argv.includes('--confirm');

if ((!email && !uidArg) || (email && uidArg) || !confirmed || !projectId) {
  usage(1);
}

const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || '';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || '';
const usingFirestoreEmulator = Boolean(firestoreHost);
const usingAuthEmulator = Boolean(authHost);

if (usingFirestoreEmulator !== usingAuthEmulator) {
  console.error(
    'Mixed emulator/production environment rejected. Set BOTH FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST, or neither.',
  );
  process.exit(1);
}

const usingEmulators = usingFirestoreEmulator && usingAuthEmulator;

if (usingEmulators) {
  if (projectId === PRODUCTION_PROJECT) {
    console.error(
      `Refusing to target production project ${PRODUCTION_PROJECT} while emulator hosts are set.`,
    );
    process.exit(1);
  }
} else if (projectId !== PRODUCTION_PROJECT) {
  console.error(
    `Production bootstrap requires --project ${PRODUCTION_PROJECT}. Received: ${projectId}`,
  );
  process.exit(1);
}

console.log('Bootstrap target');
console.log(`  project:   ${projectId}`);
console.log(`  mode:      ${usingEmulators ? 'emulators' : 'production (ADC)'}`);
console.log(`  identity:  ${email || uidArg}`);
if (usingEmulators) {
  console.log(`  auth:      ${authHost}`);
  console.log(`  firestore: ${firestoreHost}`);
}

if (!getApps().length) {
  initializeApp(
    usingEmulators
      ? { projectId }
      : { credential: applicationDefault(), projectId },
  );
}

const auth = getAuth();
const db = getFirestore();

const user = email ? await auth.getUserByEmail(email) : await auth.getUser(uidArg);

if (email && user.email && user.email.toLowerCase() !== email.toLowerCase()) {
  console.error(`Identity mismatch: requested ${email}, Auth returned ${user.email}`);
  process.exit(1);
}
if (uidArg && user.uid !== uidArg) {
  console.error(`Identity mismatch: requested uid ${uidArg}, Auth returned ${user.uid}`);
  process.exit(1);
}

console.log(`  resolved:  ${user.email || '(no email)'} (${user.uid})`);

const ref = db.collection('users').doc(user.uid);
const snap = await ref.get();

if (!snap.exists) {
  console.error(
    `No Firestore profile for ${user.email || user.uid}. Sign in once on the site so a member profile is created, then re-run this script.`,
  );
  process.exit(1);
}

const current = snap.data();
if (current.uid && current.uid !== user.uid) {
  console.error(`Profile uid mismatch for ${user.uid}`);
  process.exit(1);
}

if (current.role === 'administrator') {
  console.log(`Already administrator: ${user.email || user.uid} (${user.uid})`);
  process.exit(0);
}

await ref.update({
  role: 'administrator',
  updatedAt: FieldValue.serverTimestamp(),
});

console.log(`Promoted to administrator: ${user.email || user.uid} (${user.uid})`);
console.log(usingEmulators ? `Target: emulators / ${projectId}` : `Target: production / ${projectId}`);
