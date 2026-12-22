/**
 * The one place the official volunteer-hours destinations live. Every page that offers
 * "Log Volunteer Hours" renders `VolunteerHoursAction.astro`, which reads from here.
 *
 * 1907.fyi only links to Moose International. It never collects Moose credentials,
 * automates sign-in, reads member records, or submits hours on a member's behalf.
 */
export const volunteerHoursReporting = {
  actionLabel: 'Log Volunteer Hours',
  portalUrl: 'https://secure.mooseintl.org/MyRecord/VolunteerTime.aspx',
  appUrl: 'https://www.mooseintl.org/moose-membership-mobile-app/',
  stores: [
    { label: 'Google Play', url: 'https://play.google.com/store/apps/details?id=org.mooseintl.moosemembership' },
    { label: 'Apple App Store', url: 'https://apps.apple.com/us/app/moose-membership/id1660975214' },
  ],
  fallbackLabel: 'My Membership Record',
  fallbackUrl: 'https://secure.mooseintl.org/MyRecord/',
  newTabNotice: '(opens Moose International in a new tab)',
  externalRel: 'noopener noreferrer',
  guideHref: '/learn/volunteer-hours/',
  guideLabel: 'How to log volunteer hours',
  unscheduledNote:
    'Helped without signing up here? Log it the same way. You do not need a 1907.fyi account or sign-up to log volunteer hours.',
  signInNote:
    'You sign in on Moose International’s site with your own My Membership Record login. 1907.fyi never sees your user name or password, and it does not record or submit hours for you.',
} as const;
