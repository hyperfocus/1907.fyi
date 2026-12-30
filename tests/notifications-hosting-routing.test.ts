import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_TEST_PUSH_REWRITES,
  applyNotificationHostingRewrites,
} from '../scripts/apply-notifications-hosting-rewrites.mjs';
import {
  validateApprovedRewriteTemplate,
  validateNotificationHostingRewrites,
} from '../scripts/notifications-hosting-rewrites.mjs';

const root = path.resolve(import.meta.dirname, '..');

function hostingFixture(rewrites?: unknown[]) {
  return {
    hosting: {
      site: 'fyi-7fa4a',
      trailingSlash: true,
      redirects: [{ source: '/elections', destination: '/learn/how-members-may-discuss-lodge-elections/', type: 301 }],
      headers: [{ source: '**', headers: [{ key: 'Cache-Control', value: 'no-cache' }] }],
      ...(rewrites ? { rewrites } : {}),
    },
  };
}

describe('notification Hosting routing and private Cloud Run', () => {
  const firebaseJson = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8')) as {
    hosting: {
      trailingSlash: boolean;
      redirects: unknown[];
      headers: unknown[];
      rewrites?: Array<{ source?: string; run?: { serviceId?: string; region?: string } }>;
    };
  };
  const prepared = JSON.parse(readFileSync(path.join(root, 'scripts', 'notifications-hosting-rewrites.json'), 'utf8'));
  const setup = readFileSync(path.join(root, 'scripts', 'setup-notifications-wif.ps1'), 'utf8');
  const workflow = readFileSync(path.join(root, '.github', 'workflows', 'firebase-notifications.yml'), 'utf8');
  const client = readFileSync(path.join(root, 'src', 'lib', 'firebase', 'notification-test.ts'), 'utf8');
  const processor = readFileSync(path.join(root, 'services', 'notifications', 'src', 'index.ts'), 'utf8');

  it('accepts the live firebase.json whether notification rewrites are absent or fully applied', () => {
    expect(firebaseJson.hosting.trailingSlash).toBe(true);
    expect(validateApprovedRewriteTemplate(prepared)).toEqual(prepared);
    const verdict = validateNotificationHostingRewrites(firebaseJson.hosting.rewrites);
    expect(['pre-provisioning', 'post-provisioning']).toContain(verdict.state);
    if (verdict.state === 'pre-provisioning') {
      expect(
        (firebaseJson.hosting.rewrites ?? []).filter(
          (rewrite) => rewrite.run?.serviceId === 'notifications' || rewrite.run?.serviceId === 'notifications-api',
        ),
      ).toEqual([]);
    } else {
      expect(firebaseJson.hosting.rewrites).toEqual(expect.arrayContaining(prepared));
    }
  });

  it('accepts a post-provisioning config that also keeps unrelated Hosting rewrites', () => {
    const applied = applyNotificationHostingRewrites(
      hostingFixture([{ source: '/legacy/**', destination: '/index.html' }]),
    );
    expect(validateNotificationHostingRewrites(applied.hosting.rewrites)).toEqual({ state: 'post-provisioning' });
    expect(applied.hosting.rewrites).toEqual([...prepared, { source: '/legacy/**', destination: '/index.html' }]);
  });

  it('rejects incorrect destinations, unauthorized endpoints, partial configs, and duplicates', () => {
    expect(() =>
      validateNotificationHostingRewrites([
        { source: '/notifications/v1/test-push', run: { serviceId: 'mcp', region: 'us-central1' } },
        prepared[1],
      ]),
    ).toThrow(/notifications-api in us-central1/);
    expect(() =>
      validateNotificationHostingRewrites([
        prepared[0],
        { source: '/notifications/v1/test-push/', run: { serviceId: 'notifications-api', region: 'us-east1' } },
      ]),
    ).toThrow(/notifications-api in us-central1/);
    expect(() =>
      validateNotificationHostingRewrites([
        ...prepared,
        { source: '/notifications/v1/tick', run: { serviceId: 'notifications-api', region: 'us-central1' } },
      ]),
    ).toThrow(/Unauthorized notification Hosting rewrite/);
    expect(() =>
      validateNotificationHostingRewrites([
        ...prepared,
        { source: '/health', run: { serviceId: 'notifications-api', region: 'us-central1' } },
      ]),
    ).toThrow(/Unauthorized notification Hosting rewrite/);
    expect(() => validateNotificationHostingRewrites([prepared[0]])).toThrow(/both approved test-push paths/);
    expect(() => validateNotificationHostingRewrites([prepared[0], prepared[0], prepared[1]])).toThrow(
      /Duplicate notification Hosting rewrite/,
    );
  });

  it('preserves unrelated rewrites and other Hosting settings, and stays idempotent', () => {
    const original = hostingFixture([{ source: '/app/**', destination: '/index.html' }]);
    const first = applyNotificationHostingRewrites(structuredClone(original));
    expect(first.hosting.site).toBe('fyi-7fa4a');
    expect(first.hosting.redirects).toEqual(original.hosting.redirects);
    expect(first.hosting.headers).toEqual(original.hosting.headers);
    expect(first.hosting.rewrites).toEqual([...prepared, { source: '/app/**', destination: '/index.html' }]);

    const second = applyNotificationHostingRewrites(structuredClone(first));
    expect(second).toEqual(first);
    expect(NOTIFICATION_TEST_PUSH_REWRITES).toEqual(prepared);
  });

  it('applies the approved rewrite to a clone of live firebase.json without changing other Hosting behavior', () => {
    const live = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8')) as {
      hosting: {
        redirects: unknown[];
        headers: unknown[];
        ignore: unknown[];
        trailingSlash: boolean;
        cleanUrls: boolean;
        rewrites?: unknown[];
      };
    };
    const pre = validateNotificationHostingRewrites(live.hosting.rewrites);
    expect(['pre-provisioning', 'post-provisioning']).toContain(pre.state);

    const applied = applyNotificationHostingRewrites(structuredClone(live));
    expect(validateNotificationHostingRewrites(applied.hosting.rewrites)).toEqual({ state: 'post-provisioning' });
    expect(applied.hosting.redirects).toEqual(live.hosting.redirects);
    expect(applied.hosting.headers).toEqual(live.hosting.headers);
    expect(applied.hosting.ignore).toEqual(live.hosting.ignore);
    expect(applied.hosting.trailingSlash).toBe(live.hosting.trailingSlash);
    expect(applied.hosting.cleanUrls).toBe(live.hosting.cleanUrls);
    expect(applied.hosting.rewrites).toEqual(
      expect.arrayContaining(prepared),
    );

    const again = applyNotificationHostingRewrites(structuredClone(applied));
    expect(again).toEqual(applied);
  });

  it('detects conflicting notification routes instead of overwriting them', () => {
    expect(() =>
      applyNotificationHostingRewrites(
        hostingFixture([
          { source: '/notifications/v1/test-push', run: { serviceId: 'mcp', region: 'us-central1' } },
        ]),
      ),
    ).toThrow(/Conflicting notification Hosting rewrite destination/);
    expect(() =>
      applyNotificationHostingRewrites(
        hostingFixture([{ source: '/v1/tick', run: { serviceId: 'notifications-api', region: 'us-central1' } }]),
      ),
    ).toThrow(/Conflicting notification Hosting rewrite/);
  });

  it('forwards the Hosting path and keeps the scheduler route off Hosting', () => {
    expect(processor).toContain("'/notifications/v1/test-push'");
    expect(processor).toContain("'/notifications/v1/test-push/'");
    expect(processor).toContain("app.post('/v1/tick'");
    expect(processor).toContain("httpMode === 'processor' || combined");
    expect(processor).toContain("httpMode === 'member' || combined");
    expect(processor).not.toContain("'/notifications/v1/tick'");
    expect(client).toContain("fetch('/notifications/v1/test-push/'");
    expect(client).toContain('X-1907-Firebase-Authorization');
    expect(client).toContain('requestId: crypto.randomUUID()');
    expect(JSON.stringify(prepared)).toContain('notifications-api');
    expect(JSON.stringify(prepared)).not.toContain('/v1/tick');
    expect(JSON.stringify(prepared)).not.toContain('/health');
  });

  it('keeps the processor private and deploys a separate member test-push service', () => {
    expect(workflow).toContain('--no-allow-unauthenticated');
    expect(workflow).toContain('NOTIFICATIONS_HTTP_MODE=processor');
    expect(workflow).toContain('NOTIFICATIONS_HTTP_MODE=member');
    expect(workflow).toContain('NOTIFICATIONS_API_SERVICE: notifications-api');
    expect(workflow).toContain('node scripts/notifications-exposure-guard.mjs processor --require-mode');
    const processorDeploy = workflow.slice(
      workflow.indexOf('gcloud run deploy "${NOTIFICATIONS_SERVICE}"'),
      workflow.indexOf('gcloud run deploy "${NOTIFICATIONS_API_SERVICE}"'),
    );
    expect(processorDeploy).toMatch(/(^|\s)--no-allow-unauthenticated(\s|$)/m);
    expect(processorDeploy).not.toMatch(/(^|\s)--allow-unauthenticated(\s|$)/m);
    expect(setup).toContain('gcp-sa-firebasehosting.iam.gserviceaccount.com');
    expect(setup).toContain('roles/run.invoker');
    expect(setup).toContain('roles/iam.serviceAccountTokenCreator');
    expect(setup).toContain('must stay private');
    expect(setup).toContain('Do not grant allUsers on the private processor');
    expect(setup).toContain('AllowMemberApiPublicInvoker');
    expect(setup).toContain('notifications-api');
    expect(setup).toContain('never deploys a');
  });
});
