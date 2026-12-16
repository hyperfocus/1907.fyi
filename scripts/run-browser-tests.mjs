#!/usr/bin/env node
/**
 * Build the site against the Auth/Firestore emulator config, then run Playwright.
 * Expects firebase emulators:exec to wrap this script (or emulators already running).
 */

import { spawnSync } from 'node:child_process';

const env = {
  ...process.env,
  PUBLIC_FIREBASE_API_KEY: process.env.PUBLIC_FIREBASE_API_KEY || 'demo-api-key',
  PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.PUBLIC_FIREBASE_AUTH_DOMAIN || 'localhost',
  PUBLIC_FIREBASE_PROJECT_ID: process.env.PUBLIC_FIREBASE_PROJECT_ID || 'demo-1907-fyi',
  PUBLIC_FIREBASE_STORAGE_BUCKET: process.env.PUBLIC_FIREBASE_STORAGE_BUCKET || 'demo-1907-fyi.appspot.com',
  PUBLIC_FIREBASE_MESSAGING_SENDER_ID: process.env.PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '1234567890',
  PUBLIC_FIREBASE_APP_ID: process.env.PUBLIC_FIREBASE_APP_ID || '1:1234567890:web:demo',
  PUBLIC_FIREBASE_USE_EMULATORS: 'true',
};

function run(command, args) {
  const result = spawnSync(command, args, { env, stdio: 'inherit', shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('npm', ['run', 'build']);
run('npx', ['playwright', 'test']);
