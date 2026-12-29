#!/usr/bin/env node
/**
 * Classifies a Firebase Notifications workflow run for production reporting.
 *
 * The deploy job can finish successfully without updating Cloud Run: a superseded
 * release skips every mutation step inside the deploy lock, and a missing gate
 * skips the deploy job entirely. Job success is therefore not evidence that
 * production changed. A successful Hosting release is never a notification
 * processor deploy. The deploy job sets deployed=true only after Cloud Run
 * reports a ready revision for the commit.
 */

import { pathToFileURL } from 'node:url';

/**
 * @param {{ deployResult?: string, deployed?: string, commit?: string, revision?: string }} input
 * @returns {{ status: 'completed' | 'skipped' | 'failed-or-partial', message: string }}
 */
export function classifyNotificationsDeploy({
  deployResult = '',
  deployed = '',
  commit = '',
  revision = '',
} = {}) {
  if (deployed === 'true' && deployResult === 'success') {
    const provenance = [commit && `commit ${commit}`, revision && `revision ${revision}`].filter(Boolean).join(', ');
    return {
      status: 'completed',
      message: provenance
        ? `Production notification Cloud Run update completed (${provenance}).`
        : 'Production notification Cloud Run update completed.',
    };
  }
  if (deployResult === 'failure' || deployResult === 'cancelled' || deployed === 'true') {
    return {
      status: 'failed-or-partial',
      message:
        'Production notification Cloud Run deploy failed or may be partial. Confirm the serving revision before treating the processor as updated.',
    };
  }
  return {
    status: 'skipped',
    message:
      'Production notification Cloud Run deploy was skipped. A successful Hosting release or a successful Firebase Notifications job does not update the processor.',
  };
}

function main() {
  const verdict = classifyNotificationsDeploy({
    deployResult: (process.env.NOTIFICATIONS_DEPLOY_RESULT || '').trim(),
    deployed: (process.env.NOTIFICATIONS_DEPLOYED || '').trim(),
    commit: (process.env.NOTIFICATIONS_DEPLOY_COMMIT || process.env.GITHUB_SHA || '').trim(),
    revision: (process.env.NOTIFICATIONS_DEPLOY_REVISION || '').trim(),
  });
  console.log(`Notification deploy status: ${verdict.status}`);
  console.log(verdict.message);
  if (verdict.status === 'skipped') {
    console.log(
      'A push to main deploys notifications only when NOTIFICATIONS_DEPLOY_ENABLED is true. Otherwise dispatch Firebase Notifications on main.',
    );
    console.log('A superseded release can also skip Cloud Run inside the deploy lock while the deploy job still succeeds.');
    console.log(
      '::warning title=Notification Cloud Run not updated::' +
        `${verdict.message} Confirm GET /health on the notifications service before treating production as running this commit.`,
    );
  }
  if (verdict.status === 'failed-or-partial') {
    console.log(`::error title=Notification Cloud Run deploy incomplete::${verdict.message}`);
  }
  if (verdict.status === 'completed') {
    console.log('Confirm GET /health shows the same commit and revision before treating the processor as updated.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
