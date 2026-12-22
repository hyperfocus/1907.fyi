import {
  groupClassifications,
  operatingStatuses,
  publicationStatuses,
  recognitionStates,
  recruitmentModes,
  recruitmentStatuses,
  trusteeConfigurations,
  verificationStatuses,
  type EvidenceKind,
  type GrantCapability,
  type GroupClassification,
  type OperatingStatus,
  type PublicationStatus,
  type RecognitionState,
  type RecruitmentMode,
  type RecruitmentStatus,
  type TrusteeConfiguration,
  type VerificationStatus,
} from './types';

/** UI labels for operational organization fields. Educational standing names come from git profiles. */

export const groupClassificationLabels: Record<GroupClassification, string> = {
  'standing-committee': 'Standing committee',
  'local-committee': 'Local committee',
  'special-committee': 'Special committee',
  'member-initiative': 'Independent member initiative',
};

export const recognitionStateLabels: Record<RecognitionState, string> = {
  'established-by-general-laws': 'Established by the General Laws',
  'not-sought': 'Recognition not sought',
  proposed: 'Proposed',
  'under-review': 'Under review',
  recognized: 'Recognized',
  declined: 'Declined',
  deferred: 'Deferred',
  ended: 'Ended',
};

export const operatingStatusLabels: Record<OperatingStatus, string> = {
  active: 'Active',
  paused: 'Paused',
  inactive: 'Inactive',
  archived: 'Archived',
};

export const recruitmentStatusLabels: Record<RecruitmentStatus, string> = {
  'not-configured': 'Not configured',
  closed: 'Closed',
  open: 'Open',
  paused: 'Paused',
};

export const recruitmentModeLabels: Record<RecruitmentMode, string> = {
  serve: 'Serve',
  chair: 'Chair',
  'help-occasionally': 'Help occasionally',
};

export const verificationStatusLabels: Record<VerificationStatus, string> = {
  unverified: 'Unverified',
  'needs-review': 'Needs review',
  verified: 'Verified',
};

export const publicationStatusLabels: Record<PublicationStatus, string> = {
  private: 'Private',
  approved: 'Approved for publication',
  withdrawn: 'Approval withdrawn',
};

export const trusteeConfigurationLabels: Record<TrusteeConfiguration, string> = {
  unknown: 'Unknown (not recorded)',
  'three-trustees': 'Three Trustees',
  'one-trustee': 'One Trustee',
};

export const evidenceKindLabels: Record<EvidenceKind, string> = {
  'general-laws': 'General Laws',
  'lodge-bylaws': 'Lodge bylaws',
  'lodge-minutes-reference': 'Lodge minutes reference',
  'lodge-notice': 'Lodge notice',
  'officer-confirmation': 'Officer confirmation',
  'moose-international-notice': 'Moose International notice',
  other: 'Other documented source',
};

export const grantCapabilityLabels: Record<GrantCapability, string> = {
  'read-group-config': 'Read group configuration',
  'manage-group-config': 'Edit group configuration',
  'read-assignments': 'Read proposed and current assignments',
  'propose-assignments': 'Propose assignments',
  'read-evidence': 'Read group evidence',
  'record-evidence': 'Record group evidence',
  'review-interest': 'Review expressions of interest members shared with coordinators',
  'find-volunteers': 'Search willing volunteers and send private invitations for this group’s opportunities',
  'record-attendance': 'See the roster of this group’s started volunteer dates and record attendance',
};

export const groupClassificationOptions = groupClassifications.map((value) => ({
  value,
  label: groupClassificationLabels[value],
}));

export const recognitionStateOptions = recognitionStates.map((value) => ({
  value,
  label: recognitionStateLabels[value],
}));

export const operatingStatusOptions = operatingStatuses.map((value) => ({
  value,
  label: operatingStatusLabels[value],
}));

export const recruitmentStatusOptions = recruitmentStatuses.map((value) => ({
  value,
  label: recruitmentStatusLabels[value],
}));

export const recruitmentModeOptions = recruitmentModes.map((value) => ({
  value,
  label: recruitmentModeLabels[value],
}));

export const verificationStatusOptions = verificationStatuses.map((value) => ({
  value,
  label: verificationStatusLabels[value],
}));

export const publicationStatusOptions = publicationStatuses.map((value) => ({
  value,
  label: publicationStatusLabels[value],
}));

export const trusteeConfigurationOptions = trusteeConfigurations.map((value) => ({
  value,
  label: trusteeConfigurationLabels[value],
}));
