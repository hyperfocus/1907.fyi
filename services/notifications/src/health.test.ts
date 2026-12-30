import { describe, expect, it } from 'vitest';
import { healthPayload } from './health.js';

describe('notification health payload', () => {
  it('returns commit and revision without secrets', () => {
    expect(
      healthPayload({
        NOTIFICATIONS_BUILD_SHA: '28f9998abcdef0123456789abcdef0123456789a',
        K_REVISION: 'notifications-00002-xyz',
      }),
    ).toEqual({
      ok: true,
      commit: '28f9998abcdef0123456789abcdef0123456789a',
      revision: 'notifications-00002-xyz',
    });
  });

  it('drops an invalid commit and leaves revision empty when unset', () => {
    expect(healthPayload({ NOTIFICATIONS_BUILD_SHA: 'not-a-sha' })).toEqual({
      ok: true,
      commit: null,
      revision: null,
    });
  });
});
