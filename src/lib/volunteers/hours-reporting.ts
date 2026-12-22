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
 *
 * It never suggests an activity type and never says an activity qualifies. Opportunity records do not
 * establish eligibility under the verified sources (the guide lists cleaning, repairs, event setup and
 * committee work as unaddressed), and attendance only says the member was there.
 */

/** Moose International's form allows up to 250 characters (January 2026 instructions, p. 2). */
export const MAX_ACTIVITY_DESCRIPTION = 250;

/** Shown with every report panel and echoed by the optional reminder. */
export const reportingEligibilityNote =
  'Attendance does not decide whether this activity can be reported. Whether it counts, and which activity type to choose in Moose International, may need confirmation: check the reporting instructions or ask the Moose International Membership Department.';

/**
 * A factual description the member can copy, at most 250 characters. It names the activity and role
 * the member signed up for; it never claims tasks, hours or eligibility the record does not show.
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
  description: string;
  eligibilityNote: string;
  portalUrl: string;
  guideHref: string;
}

export function reportingAssistance(input: {
  opportunity: Pick<VolunteerOpportunityRecord, 'title'>;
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
    description: suggestedActivityDescription({ title: input.opportunity.title, role: input.role }),
    eligibilityNote: reportingEligibilityNote,
    portalUrl: volunteerHoursReporting.portalUrl,
    guideHref: volunteerHoursReporting.guideHref,
  };
}
