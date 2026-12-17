import type { APIRoute } from 'astro';
import { getFirebasePublicConfig } from '../lib/firebase/config';

/**
 * Build-time public Firebase web config for the existing service worker.
 * Cold-started workers fetch this when no page has posted config yet.
 * Contains only public client fields — never a private VAPID key or credentials.
 */
export const GET: APIRoute = () => {
  const config = getFirebasePublicConfig();
  const body = config
    ? {
        apiKey: config.apiKey,
        authDomain: config.authDomain,
        projectId: config.projectId,
        storageBucket: config.storageBucket,
        messagingSenderId: config.messagingSenderId,
        appId: config.appId,
      }
    : {};
  return new Response(JSON.stringify(body), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache',
    },
  });
};
