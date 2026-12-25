import { defineConfig } from 'vitest/config';
import { sharedAliases } from './vitest.shared.ts';

export default defineConfig({
  resolve: { alias: sharedAliases },
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.emulator.test.ts'],
    environment: 'node',
  },
});
