/** Deterministic device document ids from FCM registration tokens. */

export async function fingerprintToken(token: string): Promise<string> {
  const data = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function deviceDocumentId(tokenFingerprint: string): string {
  return tokenFingerprint.slice(0, 40);
}

export function detectPlatform(userAgent: string): string {
  const ua = userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/android/.test(ua)) return 'android';
  if (/mac os x|macintosh/.test(ua)) return 'macos';
  if (/windows/.test(ua)) return 'windows';
  if (/linux/.test(ua)) return 'linux';
  return 'unknown';
}

export function isIosHomeScreenRequired(userAgent: string, displayModeStandalone: boolean): boolean {
  const ua = userAgent.toLowerCase();
  const isIos = /iphone|ipad|ipod/.test(ua);
  if (!isIos) return false;
  // iOS Safari only delivers web push for Home Screen / installed web apps.
  return !displayModeStandalone;
}
