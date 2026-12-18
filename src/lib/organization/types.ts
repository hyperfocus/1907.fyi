import type { AuthorityLevel } from '../schemas';

/**
 * Educational organization model. Everything here is static, git-reviewed definition from the
 * governing documents. Local facts (assignments, rosters, recruitment, recognized local groups) are
 * operational data and are deliberately absent; see `LocalCommitteeInformation` and
 * docs/ORGANIZATION.md for the integration points reserved for that later work.
 */

/** The eleven standing committees, in the order General Laws §35.5 lists them. */
export const standingCommitteeIds = [
  'moose-charities',
  'financial-review',
  'membership',
  'application-review',
  'heart-of-the-community',
  'loss-prevention',
  'communications',
  'government-relations',
  'activities',
  'moose-legion',
  'ritual',
] as const;
export type StandingCommitteeId = (typeof standingCommitteeIds)[number];

/** The two Board structures the General Laws authorize (§33.1). */
export const trusteeModels = ['three-trustees', 'one-trustee'] as const;
export type TrusteeModel = (typeof trusteeModels)[number];

export const trusteeModelLabels: Record<TrusteeModel, string> = {
  'three-trustees': 'Three Trustees',
  'one-trustee': 'One Trustee',
};

/** Task-based filters for the committee directory. A committee can match several. */
export const committeeInterests = [
  'welcome',
  'events',
  'community',
  'fundraising',
  'communicate',
  'safety',
  'records',
  'ceremony',
] as const;
export type CommitteeInterest = (typeof committeeInterests)[number];

export const committeeInterestLabels: Record<CommitteeInterest, string> = {
  welcome: 'Welcome and keep members',
  events: 'Plan events and activities',
  community: 'Serve the community',
  fundraising: 'Support Moose charities',
  communicate: 'Write and share information',
  safety: 'Keep the lodge safe',
  records: 'Review records carefully',
  ceremony: 'Ceremonies and tradition',
};

/**
 * Where a statement comes from. This decides its label, so a handbook suggestion or an editor's idea
 * is never shown as a General Laws requirement.
 */
export const statementBases = ['general-laws', 'handbook', 'editorial'] as const;
export type StatementBasis = (typeof statementBases)[number];

export const statementBasisLabels: Record<StatementBasis, string> = {
  'general-laws': 'General Laws requirement',
  handbook: 'Handbook guidance',
  editorial: 'Suggestion from the editors',
};

export const statementBasisAuthority: Record<StatementBasis, AuthorityLevel> = {
  'general-laws': 'moose-international',
  handbook: 'moose-international',
  editorial: 'recommended-practice',
};

/** Groups shown on the chart and in the directory. */
export const organizationGroups = ['membership', 'board', 'appointed', 'committees', 'special'] as const;
export type OrganizationGroup = (typeof organizationGroups)[number];

/**
 * Relationship types. Each describes an authority or reporting link stated in a source. Shared
 * subject matter alone is never a relationship.
 */
export const relationshipTypes = [
  'elects',
  'nominates',
  'serves-on',
  'chairs',
  'appoints',
  'reports-to',
  'presides-in-absence',
  'requires-reports',
  'concurrence',
] as const;
export type RelationshipType = (typeof relationshipTypes)[number];

export const relationshipTypeLabels: Record<RelationshipType, string> = {
  elects: 'Elects',
  nominates: 'Nominates',
  'serves-on': 'Serves on',
  chairs: 'Chairs',
  appoints: 'Appoints',
  'reports-to': 'Reports to',
  'presides-in-absence': 'Presides in absence',
  'requires-reports': 'May require reports',
  concurrence: 'Needs concurrence',
};

/** The same link read from the receiving end, for example "Chaired by Trustees". */
export const relationshipPassiveLabels: Record<RelationshipType, string> = {
  elects: 'Elected by',
  nominates: 'Nominated by',
  'serves-on': 'Includes',
  chairs: 'Chaired by',
  appoints: 'Appointed by',
  'reports-to': 'Receives reports from',
  'presides-in-absence': 'Presiding covered by',
  'requires-reports': 'Reports when required to',
  concurrence: 'Concurrence given by',
};

/**
 * Reserved for Phase B. A sanitized, dated local projection that an authorized reviewer approves for
 * publication (for example, "Chair information not published" or an approved summary). Nothing
 * populates this today, and components must render the no-roster state when it is absent.
 */
export interface LocalCommitteeInformation {
  committeeId: StandingCommitteeId;
  summary: string;
  asOf: string;
  sourceLabel: string;
}
