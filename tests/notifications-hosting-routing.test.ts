import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_TEST_PUSH_REWRITES,
  applyNotificationHostingRewrites,
} from '../scripts/apply-notifications-hosting-rewrites.mjs';

const root = path.resolve(import.meta.dirname, '..');

describe('notification Hosting routing and private Cloud Run', () => {
  const firebaseJson = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8')) as {
    hosting: {
      trailingSlash: boolean;
      rewrites?: Array<{ source?: string; run?: { serviceId?: string; region?: string } }>;
    };
  };
  const prepared = JSON.parse(readFileSync(path.join(root, 'scripts', 'notifications-hosting-rewrites.json'), 'utf8'));
  const setup = readFileSync(path.join(root, 'scripts', 'setup-notifications-wif.ps1'), 'utf8');
  const workflow = readFileSync(path.join(root, '.github', 'workflows', 'firebase-notifications.yml'), 'utf8');
  const client = readFileSync(path.join(root, 'src', 'lib', 'firebase', 'notification-test.ts'), 'utf8');
  const processor = readFileSync(path.join(root, 'services', 'notifications', 'src', 'index.ts'), 'utf8');

  it('keeps live Hosting deployable until Cloud Run service notifications exists', () => {
    expect(firebaseJson.hosting.trailingSlash).toBe(true);
    expect(firebaseJson.hosting.rewrites ?? []).toEqual([]);
    expect(JSON.stringify(firebaseJson)).not.toContain('"run"');
  });

  it('prepares only the current-device test path for the private notifications service', () => {
    expect(prepared).toEqual([
      { source: '/notifications/v1/test-push', run: { serviceId: 'notifications', region: 'us-central1' } },
      { source: '/notifications/v1/test-push/', run: { serviceId: 'notifications', region: 'us-central1' } },
    ]);
    expect(NOTIFICATION_TEST_PUSH_REWRITES).toEqual(prepared);
    expect(JSON.stringify(prepared)).not.toContain('/v1/tick');
    expect(JSON.stringify(prepared)).not.toContain('/health');
    const applied = applyNotificationHostingRewrites({ hosting: { trailingSlash: true } });
    expect(applied.hosting.rewrites).toEqual(prepared);
  });

  it('forwards the Hosting path and keeps the scheduler route off Hosting', () => {
    expect(processor).toContain("'/notifications/v1/test-push'");
    expect(processor).toContain("'/notifications/v1/test-push/'");
    expect(processor).toContain("app.post('/v1/tick'");
    expect(processor).not.toContain("'/notifications/v1/tick'");
    expect(client).toContain("fetch('/notifications/v1/test-push/'");
    expect(client).toContain('X-1907-Firebase-Authorization');
  });

  it('keeps Cloud Run private and grants Hosting invoker only after the service exists', () => {
    expect(workflow).toContain('--no-allow-unauthenticated');
    expect(workflow).not.toContain('--allow-unauthenticated');
    expect(workflow).toContain('allUsers and allAuthenticatedUsers are not allowed');
    expect(setup).toContain('gcp-sa-firebasehosting.iam.gserviceaccount.com');
    expect(setup).toContain('roles/run.invoker');
    expect(setup).toContain('must stay private');
    expect(setup).toContain('Do not grant allUsers');
    expect(setup).toContain('never deploys a');
  });
});
