import { site } from '../site';
import { volunteerHoursReporting } from '../volunteer-hours';
import type { VolunteerOpportunityRecord } from './types';

/**
 * Milestone 4B reporting assistance: after an organizer records that a member attended, My commitments
 * helps the member enter the activity in Moose International, the system of record for volunteer hours.
 *
 * It only prepares text and opens Moose International's own page. It stores nothing, counts no hours,
 * submits nothing and never learns whether the member entered anything. The member enters the hours
 * they actually worked in Moose International.
 */

/** Activity types on Moose International's Volunteer Activity Details form (see /learn/volunteer-hours/). */
export const activityTypes = {
  lodge: 'Lodge Volunteer Activity',
  community: 'Moose-initiated Heart of the Community Activity',
} as const;
export type ActivityTypeKey = keyof typeof activityTypes;

/** Moose International's form allows up to 250 characters (January 2026 instructions, p. 2). */
export const MAX_ACTIVITY_DESCRIPTION = 250;

export interface ClassificationSuggestion {
  key: ActivityTypeKey;
  label: string;
  why: string;
}

type ClassifiedFields = Pick<VolunteerOpportunityRecord, 'serviceScope' | 'groupId' | 'origin'>;

/**
 * A suggested activity type, or null when the opportunity does not say enough. Never a determination:
 * Moose International decides what counts, and the guide lists activities the sources do not address.
 *
 * - Lodge work (service scope `lodge`, or unset, the default): Lodge Volunteer Activity.
 * - Community service organized by the lodge (scope `community`, sponsored by a lodge committee or
 *   group, and not marked as an independent event): Moose-initiated Heart of the Community Activity.
 * - Anything else, including community work the lodge did not organize: no suggestion. Help an
 *   individual gives on their own is not credited as a lodge effort, so it is never suggested as one.
 */
export function suggestActivityType(opportunity: ClassifiedFields): ClassificationSuggestion | null {
  const scope = opportunity.serviceScope ?? 'lodge';
  if (scope === 'lodge') {
    return {
      key: 'lodge',
      label: activityTypes.lodge,
      why: 'This opportunity was set up as volunteer work for the lodge.',
    };
  }
  if (opportunity.groupId && opportunity.origin !== 'independent') {
    return {
      key: 'community',
      label: activityTypes.community,
      why: 'This opportunity was set up as community service organized by a lodge committee or group.',
    };
  }
  return null;
}

/**
 * A starting description the member can edit, at most 250 characters. It names the activity and role
 * the member signed up for; it never claims tasks or hours the record does not show.
 */
export function suggestedActivityDescription(input: { title: string; role: string | null }): string {
  const role = input.role?.trim() ? ` as ${input.role.trim()}` : '';
  const tail = ` for ${site.lodge}.`;
  const lead = `Volunteered${role} with `;
  const room = MAX_ACTIVITY_DESCRIPTION - lead.length - tail.length;
  let title = input.title.trim().replace(/\s+/g, ' ') || 'a lodge volunteer activity';
  if (title.length > room) title = `${title.slice(0, Math.max(0, room - 1)).trimEnd()}…`;
  return `${lead}${title}${tail}`.slice(0, MAX_ACTIVITY_DESCRIPTION);
}

export interface ReportingAssistance {
  lodge: string;
  /** "Friday, March 5, 2027" style, as shown elsewhere on the site. */
  date: string;
  activity: string;
  role: string | null;
  sponsor: string | null;
  suggestion: ClassificationSuggestion | null;
  description: string;
  portalUrl: string;
  guideHref: string;
}

export function reportingAssistance(input: {
  opportunity: ClassifiedFields & Pick<VolunteerOpportunityRecord, 'title'>;
  date: string;
  role: string | null;
  sponsor: string | null;
}): ReportingAssistance {
  return {
    lodge: site.lodge,
    date: input.date,
    activity: input.opportunity.title,
    role: input.role,
    sponsor: input.sponsor,
    suggestion: suggestActivityType(input.opportunity),
    description: suggestedActivityDescription({ title: input.opportunity.title, role: input.role }),
    portalUrl: volunteerHoursReporting.portalUrl,
    guideHref: volunteerHoursReporting.guideHref,
  };
}

/** Plain text of the summary, for members who copy everything at once or whose clipboard fails. */
export function reportingSummaryText(assistance: ReportingAssistance): string {
  return [
    `Lodge: ${assistance.lodge}`,
    `Date: ${assistance.date}`,
    `Activity: ${assistance.activity}`,
    ...(assistance.role ? [`Role: ${assistance.role}`] : []),
    ...(assistance.sponsor ? [`Sponsoring group: ${assistance.sponsor}`] : []),
    `Suggested activity type: ${assistance.suggestion?.label ?? 'see the guide'}`,
    `Description: ${assistance.description}`,
  ].join('\n');
}
