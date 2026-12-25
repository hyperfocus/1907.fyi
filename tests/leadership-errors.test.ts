import { describe, expect, it } from 'vitest';
import { LeaderPortraitTransferError, leadershipErrorMessage, portraitStep } from '../src/lib/leadership/errors';

const firebaseError = (code: string) => Object.assign(new Error(`Firebase Storage: failed (${code})`), { code });

describe('leadership portrait errors', () => {
  it('labels the failed step and keeps the Firebase code', async () => {
    const failure = await portraitStep('staging-read', () => Promise.reject(firebaseError('storage/retry-limit-exceeded'))).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(LeaderPortraitTransferError);
    expect(failure).toMatchObject({ step: 'staging-read', storageCode: 'storage/retry-limit-exceeded' });
    expect(await portraitStep('preview', () => Promise.resolve('ok'))).toBe('ok');
  });

  it('explains a blocked read, says nothing was published and points to the CORS setup', () => {
    const message = leadershipErrorMessage(new LeaderPortraitTransferError('staging-read', firebaseError('storage/retry-limit-exceeded')));
    expect(message).toContain('(storage/retry-limit-exceeded)');
    expect(message).toContain('Nothing was published');
    expect(message).toContain('CORS');
    expect(message).toContain('docs/DEPLOYMENT.md');
  });

  it('gives a specific next step for refused, missing and over-quota objects', () => {
    expect(leadershipErrorMessage(new LeaderPortraitTransferError('public-upload', firebaseError('storage/unauthorized')))).toContain(
      'sign in again',
    );
    expect(leadershipErrorMessage(new LeaderPortraitTransferError('preview', firebaseError('storage/object-not-found')))).toContain(
      'Choose the photo again',
    );
    expect(leadershipErrorMessage(new LeaderPortraitTransferError('staging-upload', firebaseError('storage/quota-exceeded')))).toContain(
      'quota',
    );
  });

  it('only says the public page is unchanged when publishing stopped', () => {
    expect(leadershipErrorMessage(new LeaderPortraitTransferError('preview', firebaseError('storage/unknown')))).not.toContain(
      'Nothing was published',
    );
    expect(leadershipErrorMessage(new LeaderPortraitTransferError('public-upload', firebaseError('storage/unknown')))).toContain(
      'Nothing was published',
    );
  });

  it('falls back to the plain message for other errors', () => {
    expect(leadershipErrorMessage(new Error('Check the name.'))).toBe('Check the name.');
    expect(leadershipErrorMessage(new LeaderPortraitTransferError('preview', 'opaque'))).toMatch(/^The saved photo could not be loaded/);
  });
});
