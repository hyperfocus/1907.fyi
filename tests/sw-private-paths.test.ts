import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('service worker private path policy', () => {
  const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');

  it('uses a bumped cache version and excludes account/admin from page cache', () => {
    expect(source).toContain("CACHE_VERSION = 'v5'");
    expect(source).toContain("pathname.startsWith('/account/')");
    expect(source).toContain("pathname.startsWith('/admin/')");
    expect(source).toContain('networkOnly');
    expect(source).toContain("request.headers.has('Authorization')");
  });

  it('loads Firebase scripts during worker evaluation and registers handlers at startup', () => {
    expect(source).toContain("FIREBASE_SW_CONFIG_URL = '/firebase-sw-config.json'");
    expect(source).toContain('ensureFirebaseMessagingReady');
    expect(source).toContain("addEventListener('push'");
    expect(source).toContain('onBackgroundMessage');
    expect(source).toContain("addEventListener('notificationclick'");
    // importScripts must run at evaluation time, not only inside activate/push.
    const importIndex = source.indexOf('importScripts(');
    const activateIndex = source.indexOf("addEventListener('activate'");
    expect(importIndex).toBeGreaterThan(-1);
    expect(importIndex).toBeLessThan(activateIndex);
    expect(source).toContain('handledPushIds');
  });
});


