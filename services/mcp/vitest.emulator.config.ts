import { defineConfig } from 'vitest/config';
import { sharedAliases } from './vitest.shared.ts';

/** End-to-end tests against the Firebase Auth and Firestore emulators running the real firestore.rules. */
export default defineConfig({
  resolve: { alias: sharedAliases },
  test: {
    include: ['src/**/*.emulator.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
