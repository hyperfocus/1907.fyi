import {
  interestModes,
  isLocalGroupId,
  isStandingGroupId,
  lodgeCommitteeClassifications,
  type GroupClassification,
  type InterestMode,
  type InterestStatus,
  type OrganizationGroupRecord,
  type OrganizationPublicGroupRecord,
  type RecognitionState,
} from './types';

/**
 * Milestone 1A: public group display and private expressions of interest. Pure helpers shared by the
 * adapter, the pages and the tests. `firestore.rules` enforces the same conditions; these exist so
 * the interface says what the rules will decide, never to replace them.
 */

export type PublicGroupFields = Omit<OrganizationPublicGroupRecord, 'updatedAt'>;

/**
 * The lodge keeps dates in America/New_York. Rules cannot read a time zone, so they compare dates
 * at both possible offsets: a window opens on the later reading of the date (UTC−5) and closes on
 * the earlier (UTC−4). Near midnight this can refuse for up to an hour; it never accepts early or late.
 */
export function lodgeDateBounds(now: Date): { earliest: string; latest: string } {
  const at = (offsetHours: number) => new Date(now.getTime() - offsetHours * 3_600_000).toISOString().slice(0, 10);
  return { earliest: at(5), latest: at(4) };
}

/** The public display a group may have, or null when it must have none. */
export function publicGroupFor(group: OrganizationGroupRecord): PublicGroupFields | null {
  if (group.publication !== 'approved' || typeof group.approvedVersion !== 'number') return null;
  if (group.verificationStatus !== 'verified') return null;
  if (!group.reviewBy) return null;
  if (group.operatingStatus !== 'active' && group.operatingStatus !== 'paused') return null;
  if ((lodgeCommitteeClassifications as readonly string[]).includes(group.classification) && group.recognition !== 'recognized') {
    return null;
  }
  return {
    groupId: group.groupId,
    classification: group.classification,
    name: group.name,
    localSummary: group.localSummary,
    recognition: group.recognition,
    operatingStatus: group.operatingStatus,
    recruitment: {
      status: group.recruitment.status,
      modes: group.recruitment.modes.filter((mode) => mode !== 'chair'),
      opensOn: group.recruitment.opensOn,
      closesOn: group.recruitment.closesOn,
    },
    approvedVersion: group.approvedVersion,
    visibleUntil: group.reviewBy,
  };
}

/** Whether the stored display already matches what the group allows. */
export function publicGroupMatches(stored: Partial<OrganizationPublicGroupRecord> | null, wanted: PublicGroupFields | null): boolean {
  if (!stored && !wanted) return true;
  if (!stored || !wanted) return false;
  return stored.approvedVersion === wanted.approvedVersion && stored.visibleUntil === wanted.visibleUntil;
}

/** A public display is shown only until its review date. */
export function publicGroupCurrent(display: Pick<OrganizationPublicGroupRecord, 'visibleUntil'>, now: Date): boolean {
  return display.visibleUntil >= lodgeDateBounds(now).latest;
}

export type InterestAvailability =
  | 'open'
  | 'not-listed'
  | 'review-due'
  | 'group-paused'
  | 'not-configured'
  | 'closed'
  | 'paused'
  | 'not-yet-open'
  | 'ended'
  | 'no-modes';

export interface InterestAvailabilityResult {
  state: InterestAvailability;
  modes: InterestMode[];
}

export function interestAvailability(display: OrganizationPublicGroupRecord | PublicGroupFields | null, now: Date): InterestAvailabilityResult {
  if (!display) return { state: 'not-listed', modes: [] };
  const { earliest, latest } = lodgeDateBounds(now);
  if (display.visibleUntil < latest) return { state: 'review-due', modes: [] };
  if (display.operatingStatus !== 'active') return { state: 'group-paused', modes: [] };
  const recruitment = display.recruitment;
  if (recruitment.status === 'not-configured') return { state: 'not-configured', modes: [] };
  if (recruitment.status === 'closed') return { state: 'closed', modes: [] };
  if (recruitment.status === 'paused') return { state: 'paused', modes: [] };
  if (recruitment.opensOn && recruitment.opensOn > earliest) return { state: 'not-yet-open', modes: [] };
  if (recruitment.closesOn && recruitment.closesOn < latest) return { state: 'ended', modes: [] };
  const modes = interestModes.filter((mode) => recruitment.modes.includes(mode));
  if (modes.length === 0) return { state: 'no-modes', modes: [] };
  return { state: 'open', modes };
}

export const interestModeLabels: Record<InterestMode, string> = {
  serve: 'Participate regularly',
  'help-occasionally': 'Help occasionally',
};

export const interestModeDescriptions: Record<InterestMode, string> = {
  serve: 'Take part in the group’s regular meetings and ongoing work.',
  'help-occasionally': 'Lend a hand now and then, when a task fits your time.',
};

export const interestStatusLabels: Record<InterestStatus, string> = {
  submitted: 'Interest submitted',
  withdrawn: 'Withdrawn',
};

export const publicClassificationLabels: Record<GroupClassification, string> = {
  'standing-committee': 'Standing committee',
  'local-committee': 'Local committee',
  'special-committee': 'Special committee',
  'member-initiative': 'Member-led initiative',
};

/** What the public label says about recognition. Member-led initiatives are never presented as lodge committees. */
export function publicRecognitionNote(classification: GroupClassification, recognition: RecognitionState): string {
  if (classification === 'standing-committee') return 'Required of every lodge by the General Laws (§35.5).';
  if (classification === 'member-initiative') {
    return recognition === 'recognized'
      ? 'Member-led initiative recognized by the lodge. It is not a standing committee.'
      : 'Member-led initiative. It is not an official lodge committee.';
  }
  return 'Recognized by the lodge.';
}

export const interestAvailabilityMessages: Record<InterestAvailability, string> = {
  open: 'This group is accepting expressions of interest.',
  'not-listed': 'This site is not taking expressions of interest for this group. To offer help, speak with a lodge officer.',
  'review-due': 'This group’s listing is due for review, so this site is not taking expressions of interest right now.',
  'group-paused': 'This group is paused. This site is not taking expressions of interest right now.',
  'not-configured': 'This site is not taking expressions of interest for this group. To offer help, speak with a lodge officer.',
  closed: 'Expressions of interest are closed for this group.',
  paused: 'Expressions of interest are paused for this group.',
  'not-yet-open': 'Expressions of interest have not opened yet for this group.',
  ended: 'The period for expressions of interest has ended for this group.',
  'no-modes': 'This site is not taking expressions of interest for this group right now.',
};

/** Shown before every submission and on the confirmation. */
export const interestNotices = [
  'Expressing interest is not an official committee appointment.',
  'It does not establish Moose membership or eligibility to serve.',
  'It is not a confirmed volunteer commitment.',
  'It does not give you any website permissions.',
] as const;

/** Who can see a request, shown before submission. */
export const interestVisibilityNote =
  'Website administrators can see your website account (the name and email you signed in with), the group, how you would like to help, when you submitted, whether you have withdrawn and whether you shared your request with coordinators. If you choose to share it, the group’s website coordinators can also see your name, your email, how you would like to help and when you submitted, until you stop sharing or withdraw. Nobody else can see it: not other members, not coordinators of other groups, and nothing is shown publicly. No phone number or other details are collected.';

/** Explains coordinator sharing next to the choice, before submission and in My committees. */
export const interestSharingNote =
  'Website coordinators are accounts a website administrator has designated to follow up on interest for this group. A coordinator designation is not a lodge office, a committee chair or proof of Moose membership. Sharing is optional: you can stop sharing at any time from My committees, and withdrawing stops it too.';

export const interestSharingLabel = 'Share my name and email with this group’s website coordinators so they can contact me';

/** Whether the group's website coordinators may see this record. Legacy records are never shared. */
export function sharedWithCoordinators(record: { status: string; coordinatorSharing?: boolean }): boolean {
  return record.status === 'submitted' && record.coordinatorSharing === true;
}

export function interestSharingStatus(shared: boolean): string {
  return shared
    ? 'Shared with this group’s website coordinators.'
    : 'Not shared with coordinators. Only website administrators can see it.';
}

export function interestHref(groupId: string): string {
  return `/get-involved/committees/interest/?group=${encodeURIComponent(groupId)}`;
}

export function groupProfileHref(groupId: string): string {
  if (isStandingGroupId(groupId)) return `/get-involved/committees/${groupId}/`;
  return `/get-involved/committees/group/?id=${encodeURIComponent(groupId)}`;
}

export function interestGroupIdFromQuery(value: string | null): string | null {
  if (!value) return null;
  return isStandingGroupId(value) || isLocalGroupId(value) ? value : null;
}
