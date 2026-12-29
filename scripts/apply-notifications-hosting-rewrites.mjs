#!/usr/bin/env node
/**
 * Adds the current-device test-push Hosting rewrites to firebase.json.
 *
 * Firebase Hosting deploy fails if Cloud Run service `notifications` does not
 * exist. Keep these rewrites out of firebase.json until the first dry-run
 * Cloud Run deploy. Do not rewrite /v1/tick or /health.
 *
 * Usage after the service exists:
 *   node scripts/apply-notifications-hosting-rewrites.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const firebasePath = path.join(root, 'firebase.json');
const rewritePath = path.join(root, 'scripts', 'notifications-hosting-rewrites.json');

export const NOTIFICATION_TEST_PUSH_REWRITES = JSON.parse(readFileSync(rewritePath, 'utf8'));

export function applyNotificationHostingRewrites(firebaseJson) {
  const hosting = firebaseJson.hosting;
  if (!hosting || typeof hosting !== 'object') {
    throw new Error('firebase.json is missing hosting');
  }
  for (const rewrite of NOTIFICATION_TEST_PUSH_REWRITES) {
    if (rewrite.run?.serviceId !== 'notifications' || rewrite.run?.region !== 'us-central1') {
      throw new Error('Notification Hosting rewrites must target notifications in us-central1');
    }
    if (!String(rewrite.source).startsWith('/notifications/v1/test-push')) {
      throw new Error('Notification Hosting rewrites may expose only the current-device test path');
    }
  }
  hosting.rewrites = NOTIFICATION_TEST_PUSH_REWRITES;
  return firebaseJson;
}

function main() {
  const firebaseJson = JSON.parse(readFileSync(firebasePath, 'utf8'));
  applyNotificationHostingRewrites(firebaseJson);
  writeFileSync(firebasePath, `${JSON.stringify(firebaseJson, null, 2)}\n`);
  console.log('Wrote notification test-push rewrites into firebase.json.');
  console.log('Deploy Hosting only after Cloud Run service notifications exists in us-central1.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
