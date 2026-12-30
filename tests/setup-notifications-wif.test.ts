import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('setup-notifications-wif.ps1 scheduler headers', () => {
  const source = readFileSync(resolve(process.cwd(), 'scripts/setup-notifications-wif.ps1'), 'utf8');

  it('uses --headers for create and --update-headers for update', () => {
    expect(source).toContain("'--update-headers', 'Content-Type=application/json'");
    expect(source).toMatch(/jobs',\s*'update',\s*'http'/);
    expect(source).toContain("'--headers', 'Content-Type=application/json'");
    expect(source).toMatch(/jobs',\s*'create',\s*'http'/);

    // The shared base args must not hard-code --headers for both paths.
    const baseBlock = source.slice(
      source.indexOf('$jobBaseArgs'),
      source.indexOf('if (Test-GCloudResource'),
    );
    expect(baseBlock).not.toContain('--headers');
    expect(baseBlock).not.toContain('--update-headers');
  });

  it('keeps create/update paths idempotent (describe then update or create+pause)', () => {
    expect(source).toContain("scheduler', 'jobs', 'describe'");
    expect(source).toContain('without changing pause state');
    expect(source).toContain("scheduler', 'jobs', 'pause'");
  });

  it('binds Hosting invoker only after Cloud Run exists and never grants public access', () => {
    expect(source).toContain('gcp-sa-firebasehosting.iam.gserviceaccount.com');
    expect(source).toContain('firebasehosting.googleapis.com');
    expect(source).toContain('must stay private');
    expect(source).toContain('Do not grant allUsers');
    expect(source).toContain('budget alert');
    expect(source).toContain('does not create or change budgets');
  });
});
