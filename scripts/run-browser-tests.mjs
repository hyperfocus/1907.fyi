#!/usr/bin/env node
/**
 * Build the site against the dedicated Auth/Firestore emulator config, then run Playwright.
 * Always forces demo-1907-fyi and PUBLIC_FIREBASE_USE_EMULATORS=true, ignoring production vars.
 * Expects firebase emulators:exec to wrap this script.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BROWSER_EMULATOR_PROJECT_ID,
  assertBrowserEmulatorIsolation,
  browserEmulatorFirebaseEnv,
  withBrowserEmulatorEnv,
} from './emulator-browser-env.mjs';

const env = withBrowserEmulatorEnv(process.env);
assertBrowserEmulatorIsolation(env);

if (!env.FIRESTORE_EMULATOR_HOST || !env.FIREBASE_AUTH_EMULATOR_HOST) {
  console.error('Browser tests require FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST.');
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, { env, stdio: 'inherit', shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, files);
    else if (/\.(js|html|mjs)$/.test(entry)) files.push(path);
  }
  return files;
}

function assertEmulatorBuildArtifact() {
  const files = walk(join(process.cwd(), 'dist'));
  const jsBlob = files
    .filter((file) => file.includes(`${join('dist', '_astro')}`) || file.replace(/\\/g, '/').includes('/_astro/'))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  const blob = jsBlob || files.map((file) => readFileSync(file, 'utf8')).join('\n');
  const required = [
    browserEmulatorFirebaseEnv.PUBLIC_FIREBASE_API_KEY,
    BROWSER_EMULATOR_PROJECT_ID,
    browserEmulatorFirebaseEnv.PUBLIC_FIREBASE_APP_ID,
    '__1907TestAuth',
  ];
  const missing = required.filter((value) => !blob.includes(value));
  if (missing.length) {
    console.error(`Emulator browser build missing expected markers: ${missing.join(', ')}`);
    process.exit(1);
  }
  // Production Firebase client config must not be inlined into JS (HTML may still mention fyi-7fa4a in docs).
  if (blob.includes('should-be-overwritten-prod-key') || blob.includes('"fyi-7fa4a"') || blob.includes("'fyi-7fa4a'")) {
    console.error('Emulator browser JS unexpectedly embeds production Firebase project config');
    process.exit(1);
  }
  console.log('Emulator browser build is isolated to demo-1907-fyi with test hooks.');
}

run('npm', ['run', 'build']);
assertEmulatorBuildArtifact();
const playwrightArgs = ['playwright', 'test', ...process.argv.slice(2)];
run('npx', playwrightArgs);
