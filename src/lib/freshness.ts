import { formatDate } from './dates';
import type { AuthorityLevel } from './schemas';

export function freshnessNote(authority: AuthorityLevel | undefined, verifiedDate: string | undefined): string {
  if (!verifiedDate) {
    return 'This draft has not been verified and is not part of the public site.';
  }
  const checked = `Last verified ${formatDate(verifiedDate)}.`;
  if (!authority || authority === 'site-editorial') {
    return `${checked} This page explains the website. It is not a lodge rule.`;
  }
  if (authority === 'recommended-practice') {
    return `${checked} This is a recommendation, not a requirement.`;
  }
  return `${checked} Read the official source before relying on this page. Requirements can change.`;
}
