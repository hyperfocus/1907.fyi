import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyNotificationsDeploy } from '../scripts/notifications-deploy-report.mjs';

const workflow = readFileSync(path.join(import.meta.dirname, '..', '.github', 'workflows', 'firebase-notifications.yml'), 'utf8').replace(
  /\r\n/g,
  '\n',
);

describe('notification production deploy reporting', () => {
  it('treats a completed update as a ready Cloud Run revision', () => {
    expect(
      classifyNotificationsDeploy({
        deployResult: 'success',
        deployed: 'true',
        commit: 'abc1234',
        revision: 'notifications-00001-abc',
      }),
    ).toMatchObject({ status: 'completed' });
  });

  it('does not treat a successful deploy job or a Hosting release as a processor update', () => {
    expect(classifyNotificationsDeploy({ deployResult: 'success', deployed: '' })).toMatchObject({ status: 'skipped' });
    expect(classifyNotificationsDeploy({ deployResult: 'skipped', deployed: '' })).toMatchObject({ status: 'skipped' });
    expect(classifyNotificationsDeploy({ deployResult: 'success', deployed: '' }).message).toContain('Hosting release');
  });

  it('reports a failed or cancelled deploy as failed or potentially partial', () => {
    expect(classifyNotificationsDeploy({ deployResult: 'failure', deployed: '' })).toMatchObject({ status: 'failed-or-partial' });
    expect(classifyNotificationsDeploy({ deployResult: 'cancelled', deployed: '' })).toMatchObject({ status: 'failed-or-partial' });
    expect(classifyNotificationsDeploy({ deployResult: 'failure', deployed: 'true' })).toMatchObject({ status: 'failed-or-partial' });
  });

  it('sets deployed=true only after Cloud Run reports a revision, and reports from that output', () => {
    const deploy = workflow.slice(workflow.indexOf('\n  deploy:\n'), workflow.indexOf('\n  report:\n'));
    const report = workflow.slice(workflow.indexOf('\n  report:\n'));
    const mutate = deploy.indexOf('gcloud run deploy "${NOTIFICATIONS_SERVICE}"');
    const revision = deploy.indexOf('status.latestReadyRevisionName');
    const marker = deploy.indexOf('echo "deployed=true" >> "${GITHUB_OUTPUT}"');
    expect(deploy).toContain('deployed: ${{ steps.deploy.outputs.deployed }}');
    expect(deploy).toContain('id: deploy');
    expect(deploy).toContain('NOTIFICATIONS_BUILD_SHA=${GITHUB_SHA}');
    expect(deploy).toContain('--no-allow-unauthenticated');
    expect(deploy).toContain('NOTIFICATIONS_API_SERVICE');
    expect(deploy).toContain('NOTIFICATIONS_HTTP_MODE=member');
    expect(mutate).toBeGreaterThan(0);
    expect(revision).toBeGreaterThan(mutate);
    expect(marker).toBeGreaterThan(revision);
    expect(deploy.indexOf('gcloud run deploy "${NOTIFICATIONS_API_SERVICE}"')).toBeGreaterThan(mutate);
    expect(report).toContain('NOTIFICATIONS_DEPLOYED: ${{ needs.deploy.outputs.deployed }}');
    expect(report).toContain('node scripts/notifications-deploy-report.mjs');
    expect(report).not.toContain('needs.deploy.result }}" = "success"');
  });

  it('warns in GitHub Actions when a successful workflow skipped the Cloud Run update', () => {
    const report = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'notifications-deploy-report.mjs'), 'utf8');
    expect(report).toContain('::warning title=Notification Cloud Run not updated::');
    expect(report).toContain('Confirm GET /health on the notifications service before treating production as running this commit.');
  });
});
