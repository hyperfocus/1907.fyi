#!/usr/bin/env node
/**
 * Adds or reconciles the current-device test-push Hosting rewrites in firebase.json.
 *
 * Preserves unrelated Hosting rewrites and the rest of firebase.json. Detects
 * conflicting notification routes instead of overwriting them. Safe to run
 * more than once. Do not rewrite /v1/tick or /health.
 *
 * Firebase Hosting deploy fails if Cloud Run service `notifications-api` does not
 * exist. Apply only after that member API is deployed and can accept Hosting
 * invocations. Do not rewrite the private processor.
 *
 * Usage:
 *   node scripts/apply-notifications-hosting-rewrites.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  NOTIFICATION_TEST_PUSH_REWRITES,
  applyNotificationHostingRewrites,
  validateNotificationHostingRewrites,
} from './notifications-hosting-rewrites.mjs';

export { NOTIFICATION_TEST_PUSH_REWRITES, applyNotificationHostingRewrites, validateNotificationHostingRewrites };

const root = path.resolve(import.meta.dirname, '..');
const firebasePath = path.join(root, 'firebase.json');

function main() {
  const firebaseJson = JSON.parse(readFileSync(firebasePath, 'utf8'));
  applyNotificationHostingRewrites(firebaseJson);
  const verdict = validateNotificationHostingRewrites(firebaseJson.hosting.rewrites);
  if (verdict.state !== 'post-provisioning') {
    throw new Error('Notification Hosting rewrites were not applied');
  }
  writeFileSync(firebasePath, `${JSON.stringify(firebaseJson, null, 2)}\n`);
  console.log('Reconciled notification test-push rewrites in firebase.json.');
  console.log('Unrelated Hosting rewrites and other firebase.json settings were preserved.');
  console.log('Deploy Hosting only after Cloud Run service notifications-api exists in us-central1.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
