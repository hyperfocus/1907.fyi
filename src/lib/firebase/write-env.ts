import { shouldUseFirebaseEmulators } from './config';

/**
 * Production operational mutations (calendar, volunteers) are disabled on Hosting preview channels.
 * Write testing belongs on the Auth/Firestore emulators (or the live site after merge).
 */
export function operationalMutationsAllowed(): boolean {
  if (shouldUseFirebaseEmulators()) return true;
  if (typeof location === 'undefined') return false;

  const host = location.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1') return false;

  // Firebase Hosting preview channels: site--channel-id-hash.web.app
  if (host.includes('--') && host.endsWith('.web.app')) return false;
  if (host.endsWith('.web.app') && host !== 'fyi-7fa4a.web.app') return false;

  return (
    host === '1907.fyi' ||
    host === 'www.1907.fyi' ||
    host === 'fyi-7fa4a.web.app' ||
    host === 'fyi-7fa4a.firebaseapp.com'
  );
}

export function assertOperationalMutationsAllowed(feature = 'Operational'): void {
  if (!operationalMutationsAllowed()) {
    throw new Error(
      `${feature} writes are disabled on Hosting preview domains. Use the Firebase emulators for write testing.`,
    );
  }
}
