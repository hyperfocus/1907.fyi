/**
 * Member-reported local meeting schedule for Lacey Moose Lodge #1907.
 * Keep timing strings here so homepage, Meetings, and the guide share one source.
 * Do not auto-calculate next dates, emit structured event data, or treat Board
 * start time as the membership meeting time.
 */
export const membershipMeetingSchedule = {
  title: 'General membership meetings',
  qualification: 'Reported local schedule · Confirm with the lodge before traveling.',
  sessions: [
    {
      id: 'first-tuesday',
      label: 'First Tuesday of each month',
      detail: 'at 7:00 p.m.',
    },
    {
      id: 'third-tuesday',
      label: 'Third Tuesday of each month',
      detail:
        'immediately after the Board of Officers meeting. The Board starts at 7:00 p.m. Confirm the membership meeting start time with the lodge.',
    },
  ],
  venue: {
    name: 'Lacey Moose Lodge #1907',
    street: '305 North Main Street (Route 9)',
  },
  guideHref: '/meetings/general-membership-meetings/',
  guideLabel: 'Meeting Details',
} as const;

export type MembershipMeetingSchedule = typeof membershipMeetingSchedule;
