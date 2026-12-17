import { electionEditorialPolicy } from '../site';

/**
 * Patterns that indicate election-related content. Notifications must never
 * deliver campaign, candidate, nomination, or election-schedule material.
 */
const ELECTION_PATTERNS: RegExp[] = [
  /\bcandidate(s)?\b/i,
  /\bcampaign(s|ing)?\b/i,
  /\bnominat(e|es|ion|ions|ing)\b/i,
  /\belection(s)?\b/i,
  /\bballot(s|ing)?\b/i,
  /\bopen\s+position(s)?\b/i,
  /\belection\s+result(s)?\b/i,
  /\bvote\s+for\b/i,
  /\bslates?\b/i,
];

export function looksLikeElectionContent(...parts: Array<string | null | undefined>): boolean {
  const text = parts.filter(Boolean).join('\n');
  if (!text.trim()) return false;
  return ELECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function electionNotificationBlockReason(
  ...parts: Array<string | null | undefined>
): string | null {
  if (!looksLikeElectionContent(...parts)) return null;
  return `Blocked by permanent election editorial policy. ${electionEditorialPolicy}`;
}
