#!/usr/bin/env node
/**
 * Runs a locally built notification image and proves its endpoint isolation before it is pushed or deployed.
 *
 *   node scripts/notifications-image-isolation.mjs IMAGE
 *
 * The containers get no Google credentials. No request here can read Firestore, run a tick, or send a message.
 */

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequester, probeMemberRoutes, probeProcessorRoutes } from './notifications-exposure-guard.mjs';

/** Environments that must stop the container from starting. */
export const REFUSED_ENVIRONMENTS = [
  [],
  ['NOTIFICATIONS_HTTP_MODE='],
  ['NOTIFICATIONS_HTTP_MODE=combined'],
  ['NOTIFICATIONS_HTTP_MODE=Member'],
  ['NOTIFICATIONS_HTTP_MODE=public'],
  ['NOTIFICATIONS_HTTP_MODE=combined', 'NOTIFICATIONS_AUTH_MODE=test', 'NOTIFICATIONS_TEST_SECRET=ci-only'],
  ['NOTIFICATIONS_HTTP_MODE=processor', 'NOTIFICATIONS_AUTH_MODE=test', 'NOTIFICATIONS_TEST_SECRET=ci-only'],
];

/** @param {string[]} args @param {number} [timeout] */
function docker(args, timeout = 60_000) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() };
}

/** @param {string[]} env */
const envArgs = (env) => env.flatMap((item) => ['--env', item]);

/** @param {string} image */
function assertRefusals(image) {
  for (const [index, env] of REFUSED_ENVIRONMENTS.entries()) {
    const name = `notifications-refused-${process.pid}-${index}`;
    const label = env.join(' ') || 'no mode';
    const { status, output } = docker(['run', '--rm', '--name', name, ...envArgs(env), image], 20_000);
    docker(['rm', '--force', name]);
    if (status !== 1 || !/NOTIFICATIONS_(HTTP|AUTH)_MODE/.test(output)) {
      throw new Error(`The container must refuse to start with ${label}. Exit status: ${status}.`);
    }
    console.log(`[image isolation] Startup refused with ${label}.`);
  }
}

/** @param {string} image @param {'member' | 'processor'} mode @param {(request: import('./notifications-exposure-guard.mjs').Requester) => Promise<unknown>} probe */
async function assertRoutes(image, mode, probe) {
  const name = `notifications-${mode}-${process.pid}`;
  const started = docker(['run', '--detach', '--name', name, '--publish', '127.0.0.1::8080', ...envArgs([`NOTIFICATIONS_HTTP_MODE=${mode}`]), image]);
  try {
    if (started.status !== 0) throw new Error(`The ${mode} container did not start: ${started.output}`);
    const port = /:(\d+)$/m.exec(docker(['port', name, '8080/tcp']).output)?.[1];
    if (!port) throw new Error(`The ${mode} container did not publish a port: ${docker(['logs', name]).output}`);
    const request = createRequester(`http://127.0.0.1:${port}`);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await request('GET', '/health');
        break;
      } catch (error) {
        if (attempt === 30) throw new Error(`The ${mode} container never answered: ${docker(['logs', name]).output}`, { cause: error });
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    await probe(request);
    console.log(`[image isolation] ${mode} mode serves only its own routes.`);
  } finally {
    docker(['rm', '--force', name]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const image = process.argv[2];
  try {
    if (!image) throw new Error('Pass the image to check.');
    assertRefusals(image);
    await assertRoutes(image, 'member', probeMemberRoutes);
    await assertRoutes(image, 'processor', probeProcessorRoutes);
  } catch (error) {
    console.error(`[image isolation] FAILED. ${error instanceof Error ? error.message : 'unknown error'}`);
    process.exit(1);
  }
}
