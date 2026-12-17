/**
 * Cloud Run copy of src/lib/notifications/election-filter.ts.
 *
 * The site module imports `electionEditorialPolicy` from src/lib/site.ts, and that
 * file type-imports Astro schemas. The string below is that constant, unchanged.
 * Keep it identical to `electionEditorialPolicy` in src/lib/site.ts.
 */
const electionEditorialPolicy =
  "1907.fyi is an independent educational resource. To respect Moose International's election communication rules and maintain neutrality, we do not publish candidate information, campaign materials, nominations, election schedules, open positions or election results. Members should consult their lodge directly for official election information.";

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
