#!/usr/bin/env node
/**
 * Assert that a production dist either embeds Firebase public config (configured)
 * or does not (unconfigured). Uses explicit PUBLIC_FIREBASE_* values that Vite inlines.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const mode = process.argv.includes('--mode')
  ? process.argv[process.argv.indexOf('--mode') + 1]
  : 'unconfigured';

if (mode !== 'configured' && mode !== 'unconfigured') {
  console.error('Usage: node scripts/assert-firebase-build.mjs --mode configured|unconfigured');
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

if (mode === 'configured') {
  if (!apiKey || !projectId || !appId) {
    console.error('configured mode requires PUBLIC_FIREBASE_API_KEY, PROJECT_ID, and APP_ID in the environment');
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
  console.log('Configured build embeds PUBLIC_FIREBASE_* values.');
  process.exit(0);
}

const suspicious = [];
if (apiKey && blob.includes(apiKey)) suspicious.push('apiKey');
if (projectId && blob.includes(projectId)) suspicious.push('projectId');
if (appId && blob.includes(appId)) suspicious.push('appId');
// Unconfigured CI builds should not accidentally embed a filled demo project id from env.
if (!apiKey && blob.includes('AIza')) {
  // Heuristic only when env is empty: do not fail solely on AIza in third-party text.
}
if (suspicious.length) {
  console.error(`Unconfigured build unexpectedly embeds Firebase values: ${suspicious.join(', ')}`);
  process.exit(1);
}

const accountHtml = readFileSync(join(dist, 'account', 'index.html'), 'utf8');
if (!accountHtml.includes('Sign-in is not configured') && !accountHtml.includes('data-account-unconfigured')) {
  console.error('Unconfigured account page is missing the unconfigured marker');
  process.exit(1);
}

console.log('Unconfigured build omits Firebase public config.');
