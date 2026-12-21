#!/usr/bin/env node
/**
 * Assert production dist Firebase configuration and that emulator test hooks never ship.
 *
 * Modes:
 *   --mode unconfigured  no PUBLIC_FIREBASE_* values embedded
 *   --mode configured    required PUBLIC_FIREBASE_* values embedded; no emulator hooks
 *   --mode deploy        deploy artifact: no emulator hooks; if env has config, it must match
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const mode = process.argv.includes('--mode')
  ? process.argv[process.argv.indexOf('--mode') + 1]
  : 'unconfigured';

if (!['configured', 'unconfigured', 'deploy'].includes(mode)) {
  console.error('Usage: node scripts/assert-firebase-build.mjs --mode configured|unconfigured|deploy');
  process.exit(1);
}

const dist = join(process.cwd(), 'dist');

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, files);
    else if (/\.(js|html|mjs)$/.test(entry)) files.push(path);
  }
  return files;
}

const files = walk(dist);
const blob = files.map((file) => readFileSync(file, 'utf8')).join('\n');

const apiKey = (process.env.PUBLIC_FIREBASE_API_KEY || '').trim();
const projectId = (process.env.PUBLIC_FIREBASE_PROJECT_ID || '').trim();
const appId = (process.env.PUBLIC_FIREBASE_APP_ID || '').trim();
const useEmulators = (process.env.PUBLIC_FIREBASE_USE_EMULATORS || '').trim();

function assertNoEmulatorLeak() {
  const leaks = [];
  if (blob.includes('__1907TestAuth')) leaks.push('__1907TestAuth');
  if (blob.includes('__1907OrganizationEvidenceDelay')) leaks.push('__1907OrganizationEvidenceDelay');
  if (blob.includes('__1907OrganizationAccessDelay')) leaks.push('__1907OrganizationAccessDelay');
  if (blob.includes('__1907InterestDelay')) leaks.push('__1907InterestDelay');
  if (blob.includes('demo-browser-test-api-key')) leaks.push('demo-browser-test-api-key');
  if (blob.includes('1:1234567890:web:browser-emulator')) leaks.push('browser-emulator app id');
  if (blob.includes('http://127.0.0.1:9099')) leaks.push('auth emulator host');
  if (useEmulators === 'true') {
    leaks.push('PUBLIC_FIREBASE_USE_EMULATORS=true in build environment');
  }
  if (leaks.length) {
    console.error(`Build must not ship emulator test configuration: ${leaks.join(', ')}`);
    process.exit(1);
  }
}

if (mode === 'deploy') {
  assertNoEmulatorLeak();
  if (apiKey && projectId && appId) {
    const missing = [];
    if (!blob.includes(apiKey)) missing.push('apiKey');
    if (!blob.includes(projectId)) missing.push('projectId');
    if (!blob.includes(appId)) missing.push('appId');
    if (missing.length) {
      console.error(`Deploy artifact missing intended Firebase values: ${missing.join(', ')}`);
      process.exit(1);
    }
    if (projectId === 'fyi-7fa4a' && blob.includes('demo-1907-fyi')) {
      console.error('Production deploy artifact unexpectedly embeds demo-1907-fyi');
      process.exit(1);
    }
    console.log('Deploy artifact embeds intended Firebase config and has no emulator hooks.');
  } else {
    console.log('Deploy artifact has no emulator hooks (Firebase config unset).');
  }
  process.exit(0);
}

if (mode === 'configured') {
  if (!apiKey || !projectId || !appId) {
    console.error('configured mode requires PUBLIC_FIREBASE_API_KEY, PROJECT_ID, and APP_ID in the environment');
    process.exit(1);
  }
  if (useEmulators === 'true') {
    console.error('configured production builds must not set PUBLIC_FIREBASE_USE_EMULATORS=true');
    process.exit(1);
  }
  const missing = [];
  if (!blob.includes(apiKey)) missing.push('apiKey');
  if (!blob.includes(projectId)) missing.push('projectId');
  if (!blob.includes(appId)) missing.push('appId');
  if (missing.length) {
    console.error(`Configured build is missing inlined Firebase values: ${missing.join(', ')}`);
    process.exit(1);
  }
  assertNoEmulatorLeak();
  console.log('Configured build embeds intended PUBLIC_FIREBASE_* values and has no emulator hooks.');
  process.exit(0);
}

// unconfigured
assertNoEmulatorLeak();
const suspicious = [];
if (apiKey && blob.includes(apiKey)) suspicious.push('apiKey');
if (projectId && blob.includes(projectId)) suspicious.push('projectId');
if (appId && blob.includes(appId)) suspicious.push('appId');
if (suspicious.length) {
  console.error(`Unconfigured build unexpectedly embeds Firebase values: ${suspicious.join(', ')}`);
  process.exit(1);
}

const accountHtml = readFileSync(join(dist, 'account', 'index.html'), 'utf8');
if (!accountHtml.includes('Sign-in is not configured') && !accountHtml.includes('data-account-unconfigured')) {
  console.error('Unconfigured account page is missing the unconfigured marker');
  process.exit(1);
}

console.log('Unconfigured build omits Firebase public config and emulator hooks.');
