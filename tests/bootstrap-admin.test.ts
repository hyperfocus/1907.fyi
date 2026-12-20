import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const script = 'scripts/bootstrap-admin.mjs';

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

// Spawns the bootstrap script per case; under full-suite parallel load a spawn can exceed the 5s default.
describe('bootstrap-admin safeguards', { timeout: 30_000 }, () => {
  it('requires --project and --confirm', () => {
    const result = run(['--email', 'a@example.com']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--project');
  });

  it('rejects mixed emulator hosts', () => {
    const result = run(
      ['--email', 'a@example.com', '--confirm', '--project', 'demo-1907-fyi'],
      {
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '',
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Mixed emulator\/production/);
  });

  it('rejects production project while emulator hosts are set', () => {
    const result = run(
      ['--email', 'a@example.com', '--confirm', '--project', 'fyi-7fa4a'],
      {
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Refusing to target production/);
  });

  it('rejects non-production project without emulators', () => {
    const result = run(
      ['--email', 'a@example.com', '--confirm', '--project', 'some-other-project'],
      {
        FIRESTORE_EMULATOR_HOST: '',
        FIREBASE_AUTH_EMULATOR_HOST: '',
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Production bootstrap requires/);
  });
});
