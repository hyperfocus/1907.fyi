#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const env = { ...process.env };
for (const key of [
  'PUBLIC_FIREBASE_API_KEY',
  'PUBLIC_FIREBASE_AUTH_DOMAIN',
  'PUBLIC_FIREBASE_PROJECT_ID',
  'PUBLIC_FIREBASE_STORAGE_BUCKET',
  'PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
  'PUBLIC_FIREBASE_APP_ID',
  'PUBLIC_FIREBASE_USE_EMULATORS',
]) {
  delete env[key];
}

const result = spawnSync('npm', ['run', 'build'], {
  env,
  stdio: 'inherit',
  shell: true,
});
process.exit(result.status ?? 1);
