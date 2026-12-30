#!/usr/bin/env node
/**
 * Validates and applies the notification current-device test-push Hosting rewrites.
 *
 * Live firebase.json may be in either legitimate state:
 * - pre-provisioning: notification rewrites are absent
 * - post-provisioning: both approved test-push paths target notifications-api in us-central1
 *
 * Hosting deploy fails if Cloud Run service `notifications-api` does not exist, so
 * the rewrite stays absent until that public member endpoint is deployed.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const rewritePath = path.join(root, 'scripts', 'notifications-hosting-rewrites.json');

export const NOTIFICATION_TEST_PUSH_REWRITES = JSON.parse(readFileSync(rewritePath, 'utf8'));

const APPROVED_SOURCES = new Set(NOTIFICATION_TEST_PUSH_REWRITES.map((rewrite) => rewrite.source));

function rewriteSource(rewrite) {
  if (typeof rewrite?.source === 'string' && rewrite.source) return rewrite.source;
  if (typeof rewrite?.regex === 'string' && rewrite.regex) return rewrite.regex;
  return '';
}

function isApprovedDestination(rewrite) {
  return rewrite?.run?.serviceId === 'notifications-api' && rewrite?.run?.region === 'us-central1' && !rewrite.run.pinTag;
}

export function isNotificationRewrite(rewrite) {
  const source = rewriteSource(rewrite);
  return (
    rewrite?.run?.serviceId === 'notifications' ||
    rewrite?.run?.serviceId === 'notifications-api' ||
    source.includes('/notifications') ||
    source.includes('test-push') ||
    source.includes('/v1/tick') ||
    /(^|\/)healthz?(\/|$)/.test(source)
  );
}

function sameApprovedRewrite(actual, expected) {
  return (
    actual?.source === expected.source &&
    isApprovedDestination(actual) &&
    actual.run.serviceId === expected.run.serviceId &&
    actual.run.region === expected.run.region
  );
}

export function validateApprovedRewriteTemplate(rewrites = NOTIFICATION_TEST_PUSH_REWRITES) {
  if (!Array.isArray(rewrites) || rewrites.length !== NOTIFICATION_TEST_PUSH_REWRITES.length) {
    throw new Error('Prepared notification Hosting rewrites must list both approved test-push paths');
  }
  for (const [index, expected] of NOTIFICATION_TEST_PUSH_REWRITES.entries()) {
    if (!sameApprovedRewrite(rewrites[index], expected)) {
      throw new Error('Prepared notification Hosting rewrites must target notifications-api in us-central1');
    }
  }
  return rewrites;
}

/**
 * @param {unknown} rewrites
 * @returns {{ state: 'pre-provisioning' | 'post-provisioning' }}
 */
export function validateNotificationHostingRewrites(rewrites = []) {
  if (rewrites == null) return { state: 'pre-provisioning' };
  if (!Array.isArray(rewrites)) {
    throw new Error('Hosting rewrites must be an array');
  }

  const notification = rewrites.filter((rewrite) => isNotificationRewrite(rewrite));
  if (notification.length === 0) {
    return { state: 'pre-provisioning' };
  }

  const seen = new Set();
  for (const rewrite of notification) {
    const source = rewriteSource(rewrite);
    if (!APPROVED_SOURCES.has(source)) {
      throw new Error(`Unauthorized notification Hosting rewrite: ${source || '(missing source)'}`);
    }
    if (seen.has(source)) {
      throw new Error(`Duplicate notification Hosting rewrite: ${source}`);
    }
    seen.add(source);
    if (!isApprovedDestination(rewrite) || rewrite.destination || rewrite.function) {
      throw new Error(`Notification Hosting rewrite ${source} must target notifications-api in us-central1`);
    }
  }

  if (seen.size !== APPROVED_SOURCES.size) {
    throw new Error('Notification Hosting rewrites must include both approved test-push paths');
  }
  return { state: 'post-provisioning' };
}

export function applyNotificationHostingRewrites(firebaseJson) {
  validateApprovedRewriteTemplate();
  const hosting = firebaseJson?.hosting;
  if (!hosting || typeof hosting !== 'object') {
    throw new Error('firebase.json is missing hosting');
  }

  const existing = hosting.rewrites == null ? [] : hosting.rewrites;
  if (!Array.isArray(existing)) {
    throw new Error('Hosting rewrites must be an array');
  }

  const unrelated = [];
  const present = new Map();
  for (const rewrite of existing) {
    if (!isNotificationRewrite(rewrite)) {
      unrelated.push(rewrite);
      continue;
    }
    const source = rewriteSource(rewrite);
    if (!APPROVED_SOURCES.has(source)) {
      throw new Error(`Conflicting notification Hosting rewrite: ${source || '(missing source)'}`);
    }
    if (present.has(source)) {
      throw new Error(`Duplicate notification Hosting rewrite: ${source}`);
    }
    if (!isApprovedDestination(rewrite) || rewrite.destination || rewrite.function) {
      throw new Error(`Conflicting notification Hosting rewrite destination for ${source}`);
    }
    present.set(source, rewrite);
  }

  hosting.rewrites = [
    ...NOTIFICATION_TEST_PUSH_REWRITES.map((rewrite) => ({
      source: rewrite.source,
      run: { serviceId: rewrite.run.serviceId, region: rewrite.run.region },
    })),
    ...unrelated,
  ];
  return firebaseJson;
}
