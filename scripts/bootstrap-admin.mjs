#!/usr/bin/env node
/**
 * Promote an existing Auth user to administrator in Firestore.
 *
 * This is the secure bootstrap path. There is no self-service privilege elevation
 * in the browser. New Google accounts always create role "member".
 *
 * Authentication for this script:
 * - Emulators: no cloud credentials (set FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST)
 * - Production: Application Default Credentials from `gcloud auth application-default login`
 *   (or WIF / user credentials). Do not use a permanent service-account JSON key file.
 *
 * Usage:
 *   node scripts/bootstrap-admin.mjs --email you@example.com --confirm
 *   node scripts/bootstrap-admin.mjs --uid <firebase-uid> --confirm
 *   node scripts/bootstrap-admin.mjs --email you@example.com --confirm --project fyi-7fa4a
 */

import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

function usage(exitCode = 1) {
  console.error(`Usage:
  node scripts/bootstrap-admin.mjs --email <address> --confirm [--project fyi-7fa4a]
  node scripts/bootstrap-admin.mjs --uid <uid> --confirm [--project fyi-7fa4a]

Environment for emulators:
  FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
  FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
`);
  process.exit(exitCode);
}

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

const email = argValue('--email');
const uidArg = argValue('--uid');
const projectId = argValue('--project') || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'fyi-7fa4a';
const confirmed = process.argv.includes('--confirm');

if ((!email && !uidArg) || (email && uidArg) || !confirmed) {
  usage(1);
}

const usingEmulators = Boolean(process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST);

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
const ref = db.collection('users').doc(user.uid);
const snap = await ref.get();

if (!snap.exists) {
  console.error(
    `No Firestore profile for ${user.email || user.uid}. Sign in once on the site so a member profile is created, then re-run this script.`,
  );
  process.exit(1);
}

const current = snap.data();
if (current.role === 'administrator') {
  console.log(`Already administrator: ${user.email || user.uid} (${user.uid})`);
  process.exit(0);
}

await ref.update({
  role: 'administrator',
  updatedAt: FieldValue.serverTimestamp(),
});

console.log(`Promoted to administrator: ${user.email || user.uid} (${user.uid})`);
console.log(usingEmulators ? 'Target: emulators' : `Target: project ${projectId}`);
