import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/firebase/config', () => ({
  shouldUseFirebaseEmulators: vi.fn(() => false),
}));

import { shouldUseFirebaseEmulators } from '../src/lib/firebase/config';
import { assertOperationalMutationsAllowed, operationalMutationsAllowed } from '../src/lib/firebase/write-env';

describe('operational write environment', () => {
  afterEach(() => {
    vi.mocked(shouldUseFirebaseEmulators).mockReturnValue(false);
    // @ts-expect-error test cleanup
    delete globalThis.location;
  });

  it('allows emulator builds', () => {
    vi.mocked(shouldUseFirebaseEmulators).mockReturnValue(true);
    expect(operationalMutationsAllowed()).toBe(true);
  });

  it('blocks Hosting preview channels and allows production hosts', () => {
    // @ts-expect-error test stub
    globalThis.location = { hostname: 'fyi-7fa4a--pr-9-abc.web.app' };
    expect(operationalMutationsAllowed()).toBe(false);
    expect(() => assertOperationalMutationsAllowed('Volunteer')).toThrow(/preview/i);
    expect(() => assertOperationalMutationsAllowed('User role')).toThrow(/preview/i);
    expect(() => assertOperationalMutationsAllowed('Saved item')).toThrow(/preview/i);
    expect(() => assertOperationalMutationsAllowed('Notification preference')).toThrow(/preview/i);
    expect(() => assertOperationalMutationsAllowed('Notification device')).toThrow(/preview/i);

    // @ts-expect-error test stub
    globalThis.location = { hostname: '1907.fyi' };
    expect(operationalMutationsAllowed()).toBe(true);
  });
});
