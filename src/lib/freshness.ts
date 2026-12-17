import { formatDate } from './dates';
import type { AuthorityLevel } from './schemas';

/** Guidance shown beside article metadata (includes verification date when present). */
export function freshnessNote(authority: AuthorityLevel | undefined, verifiedDate: string | undefined): string {
  if (!verifiedDate) {
    return 'This draft has not been verified and is not part of the public site.';
  }
  const checked = `Last verified ${formatDate(verifiedDate)}.`;
  const guidance = freshnessGuidance(authority);
  return guidance ? `${checked} ${guidance}` : checked;
}

/**
 * Always-visible interpretive warning without repeating the verification date.
 * Routine dates belong in the collapsed Article details disclosure.
 */
export function freshnessNotice(
  authority: AuthorityLevel | undefined,
  verifiedDate: string | undefined,
): string | null {
  if (!verifiedDate) {
    return 'This draft has not been verified and is not part of the public site.';
  }
  return freshnessGuidance(authority);
}

/** Authority guidance without a verification date prefix. */
export function freshnessGuidance(authority: AuthorityLevel | undefined): string | null {
  if (!authority || authority === 'site-editorial') {
    return 'This page explains the website. It is not a lodge rule.';
  }
  if (authority === 'recommended-practice') {
    return 'This is a recommendation, not a requirement.';
  }
  return 'Read the official source before relying on this page. Requirements can change.';
}
