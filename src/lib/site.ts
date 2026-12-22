import { mission } from './brand';
import type { AnnouncementCategory, ArticleSection, EventCategory, ResourceCategory } from './schemas';
import { volunteerHoursReporting } from './volunteer-hours';

export const site = {
  name: '1907.fyi',
  tagline: 'Your Lodge. Your Membership.',
  mission,
  description:
    'An independent educational and community resource for members of Lacey Moose Lodge #1907 in New Jersey.',
  url: 'https://1907.fyi',
  locale: 'en-US',
  lodge: 'Lacey Moose Lodge #1907',
} as const;

export const independenceDisclaimer =
  '1907.fyi is an independent educational and community resource created for members of Lacey Moose Lodge #1907. It is not an official website of Lacey Moose Lodge or Moose International and is not affiliated with or endorsed by either organization.';

export const electionEditorialPolicy =
  "1907.fyi is an independent educational resource. To respect Moose International's election communication rules and maintain neutrality, we do not publish candidate information, campaign materials, nominations, election schedules, open positions or election results. Members should consult their lodge directly for official election information.";

/** The Volunteer Skills Registry invitation, shared by every entry point. */
export const shareSkillsLabel = 'Share Your Skills';
export const shareSkillsInvitation =
  "Have a skill or experience you'd be willing to share? Let us know how you might be able to help.";

export const values = [
  { title: 'Inform', text: 'Point members to official sources and current lodge information.' },
  { title: 'Educate', text: 'Explain how membership, meetings, and lodge governance work, without inventing rules.' },
  { title: 'Connect', text: 'Make community news, events, and service opportunities easy to find.' },
  { title: 'Participate', text: 'Help members prepare for meetings, committees, and lodge service.' },
] as const;

export interface NavItem {
  href: string;
  label: string;
  description: string;
}

export const primaryNav: NavItem[] = [
  { href: '/calendar/', label: 'Calendar', description: 'Official lodge business, social events, volunteer opportunities, and committee activities.' },
  { href: '/volunteer/', label: 'Volunteer', description: 'One-time and recurring requests for help. A committee seat is not required.' },
  { href: '/updates/', label: 'Updates', description: 'Announcements, educational posts, and community news.' },
  { href: '/resources/', label: 'Resources', description: 'General Laws, bylaws, forms, handbooks, and New Jersey references.' },
  { href: '/meetings/', label: 'Meetings', description: 'Agendas, motions, minutes, quorum, and meeting conduct.' },
  { href: '/learn/', label: 'Learn', description: 'Orientation, responsibilities, training, and frequently asked questions.' },
  { href: '/get-involved/', label: 'Get Involved', description: 'Committees, volunteer work, community service, and participation.' },
  { href: '/about/', label: 'About', description: 'Purpose, independence, editorial standards, privacy, and terms.' },
];

export const bottomNav = [
  { href: '/', label: 'Home', icon: 'home' },
  { href: '/calendar/', label: 'Calendar', icon: 'calendar' },
  { href: '/updates/', label: 'Updates', icon: 'updates' },
  { href: '/learn/', label: 'Learn', icon: 'learn' },
] as const;

export const moreNav: NavItem[] = [
  ...primaryNav.filter((item) => !['/calendar/', '/updates/', '/learn/'].includes(item.href)),
  { href: '/search/', label: 'Search', description: 'Search articles, updates, events, and resources.' },
  { href: '/account/', label: 'My 1907', description: 'Personal dashboard for saved items, volunteer commitments, notifications, and website tools. Public reading does not require an account.' },
  { href: '/account/notifications/', label: 'Notifications', description: 'Private reminder history and notification preferences for your website account.' },
  { href: '/install/', label: 'Install the app', description: 'Add 1907.fyi to your home screen.' },
];

export interface Topic {
  slug: string;
  title: string;
  summary: string;
}

export const sectionMeta: Record<
  ArticleSection,
  { href: string; label: string; lede: string }
> = {
  learning: {
    href: '/learn/',
    label: 'Learning Center',
    lede: "Whether you're attending your first meeting, volunteering for a project or preparing to take on a leadership role, these guides will help you understand how your lodge works and how you can participate.",
  },
  meetings: {
    href: '/meetings/',
    label: 'Meetings',
    lede: 'Find out when to go, what to expect, and how to bring an idea to the lodge.',
  },
  'get-involved': {
    href: '/get-involved/',
    label: 'Get Involved',
    lede: 'Have an afternoon to spare? Look for a one-time volunteer request. If you’d like to help regularly, learn what committees do.',
  },
  about: {
    href: '/about/',
    label: 'About',
    lede: 'Why this website exists, who it is not, and how its editors handle corrections, privacy, and terms.',
  },
};

export const learningTopics: Topic[] = [
  {
    slug: 'how-to-use-this-site',
    title: 'How to use this site',
    summary: 'Find meetings, resources, and updates, and tell independent articles from official announcements.',
  },
  {
    slug: 'how-we-label-information',
    title: 'How we label information',
    summary: 'See whether a statement is a requirement, a recommendation, or an explanation of this website.',
  },
  {
    slug: 'new-member-orientation',
    title: 'New Member Orientation',
    summary: 'A welcoming guide to the Moose mission, lodge life, and practical first steps for new and longtime members.',
  },
  {
    slug: 'membership-rights-and-responsibilities',
    title: 'What can I do as a lodge member?',
    summary: 'Learn how to participate in meetings, bring forward an idea, vote on lodge business, volunteer and support your community.',
  },
  {
    slug: 'volunteer-hours',
    title: 'How to log your volunteer hours',
    summary: 'Why logging hours with Moose International matters, how to log them on the website or app, and which activity type to choose.',
  },
  {
    slug: 'organization',
    title: 'How the lodge is organized',
    summary: 'An organization chart and directory showing who elects, who appoints and where reports go.',
  },
  {
    slug: 'officer-responsibilities',
    title: 'Understanding Lodge Officers',
    summary: 'What each lodge officer is responsible for, taken from the General Laws.',
  },
  {
    slug: 'officer-training',
    title: 'Understanding Officer Training',
    summary: 'Learn what Moose International training policies and the General Laws say about lodge officer training, renewal, and alcohol server certification.',
  },
  {
    slug: 'how-members-may-discuss-lodge-elections',
    title: 'How Members May Discuss Lodge Elections',
    summary: 'What Moose International sources say members may discuss about lodge elections, and what written or electronic campaign communication they must avoid.',
  },
  {
    slug: 'committee-leadership',
    title: 'What does a committee chair do?',
    summary: 'Learn how to organize a committee project, involve volunteers, report progress and bring recommendations back to the lodge.',
  },
  {
    slug: 'committee-startup-guide',
    title: 'Committee Startup Guide',
    summary: 'Ten steps for a new chair, from purpose and direction to the first meeting, an operating plan, approvals and reporting.',
  },
  {
    slug: 'committee-authority',
    title: 'What can a committee decide?',
    summary: 'Which decisions are routine, which need the Board of Officers or the membership, and when Moose International must authorize an activity.',
  },
  {
    slug: 'committee-templates',
    title: 'Committee templates',
    summary: 'Eleven recommended templates, from a charter to a leadership handoff, to print or download.',
  },
  {
    slug: 'frequently-asked-questions',
    title: 'Frequently asked questions',
    summary: 'Answers about this website. Lodge-rule questions stay unpublished until they are verified.',
  },
  {
    slug: 'printing-articles',
    title: 'Printing an article',
    summary: 'Print a clean copy that includes the title, labels, dates, and sources.',
  },
  {
    slug: 'printable-reference-guides',
    title: 'Printable reference guides',
    summary: 'Short guides members can keep, after the underlying rules are verified.',
  },
];

export const meetingTopics: Topic[] = [
  {
    slug: 'general-membership-meetings',
    title: 'Your first general membership meeting',
    summary: 'Follow the agenda, know when to speak, and see how an idea reaches the floor.',
  },
  {
    slug: 'board-of-officers-meetings',
    title: 'Board of Officers meetings',
    summary: 'How officer meetings differ from meetings of the lodge membership.',
  },
  {
    slug: 'committee-meetings',
    title: 'Committee meetings',
    summary: 'How committees meet, keep notes, and report back.',
  },
  {
    slug: 'meeting-agendas',
    title: 'Meeting agendas',
    summary: 'What belongs on an agenda and how members can read it before they vote.',
  },
  {
    slug: 'parliamentary-procedure',
    title: 'Parliamentary procedure',
    summary: 'Where the lodge’s parliamentary authority comes from, and how to read it.',
  },
  {
    slug: 'motions-and-voting',
    title: 'Motions and voting',
    summary: 'How a proposal gets before the meeting and how a vote is taken.',
  },
  {
    slug: 'written-new-business',
    title: 'Written New Business',
    summary: 'How a member puts a written item on the agenda for New Business.',
  },
  {
    slug: 'meeting-minutes',
    title: 'Meeting minutes',
    summary: 'What minutes record, what they leave out, and how members obtain them.',
  },
  {
    slug: 'quorum-requirements',
    title: 'Quorum requirements',
    summary: 'How many members must be present before the meeting can act.',
  },
  {
    slug: 'meeting-conduct',
    title: 'Meeting conduct',
    summary: 'Expectations for debate, recognition, and orderly participation.',
  },
];

export const involvementTopics: Topic[] = [
  {
    slug: 'committees',
    title: 'Committees',
    summary: 'Search the eleven standing committees by interest and read a sourced profile of each.',
  },
  {
    slug: 'volunteer-opportunities',
    title: 'Volunteer opportunities',
    summary: 'Current requests for help. Nothing is listed until the details are confirmed.',
  },
  {
    slug: 'community-service',
    title: 'How Lacey members helped local organizations in 2021',
    summary: 'A 2021 barbecue where members presented checks and collected food for the Lacey Food Bank.',
  },
  {
    slug: 'member-participation',
    title: 'Member participation',
    summary: 'Practical ways to take part in meetings and lodge life.',
  },
];

export const topicsBySection: Record<ArticleSection, Topic[]> = {
  learning: learningTopics,
  meetings: meetingTopics,
  'get-involved': involvementTopics,
  about: [],
};

export interface ResourceGroup {
  id: ResourceCategory;
  title: string;
  empty: string;
}

export const resourceGroups: ResourceGroup[] = [
  {
    id: 'general-laws',
    title: 'Moose International General Laws',
    empty: 'The current General Laws will be linked here. This site does not reprint them.',
  },
  {
    id: 'bylaws',
    title: 'Lodge bylaws',
    empty: 'Lacey Moose Lodge #1907’s bylaws will be linked here after an official copy is verified. Unofficial versions are not published.',
  },
  {
    id: 'forms',
    title: 'Official forms',
    empty: 'Official forms will be linked here after they are verified. The committee templates on this site are recommendations, not official forms.',
  },
  {
    id: 'handbooks',
    title: 'Officer handbooks',
    empty: 'The Officers’ & Committeemen’s Handbook and the Official Administrator’s Manual are linked under “Which document covers what?” above and from the pages that cite them.',
  },
  {
    id: 'training',
    title: 'Training resources',
    empty: 'Training links will be added after the material and its publisher are confirmed.',
  },
  {
    id: 'new-jersey',
    title: 'New Jersey nonprofit resources',
    empty: 'Public New Jersey and federal references for members who want to read the law themselves.',
  },
  {
    id: 'parliamentary',
    title: 'Parliamentary authority',
    empty: 'A link to the parliamentary authority adopted by the organization will be listed here.',
  },
];

export const eventCategoryLabels: Record<EventCategory, string> = {
  official: 'Official lodge business',
  social: 'Social event',
  volunteer: 'Volunteer opportunity',
  committee: 'Committee activity',
};

export const announcementCategoryLabels: Record<AnnouncementCategory, string> = {
  announcement: 'Announcement',
  education: 'Educational post',
  community: 'Community news',
};

export const volunteerKindLabels = {
  preparation: 'Event preparation',
  cleanup: 'Event cleanup',
  maintenance: 'Facility maintenance',
  'community-service': 'Community service',
  fundraising: 'Fundraising assistance',
  'special-project': 'Special project',
  general: 'General request for assistance',
} as const;

export const volunteerStatusLabels = {
  draft: 'Draft',
  open: 'Open',
  filled: 'Filled',
  completed: 'Completed',
  cancelled: 'Cancelled',
  archived: 'Archived',
} as const;

export const volunteerServiceScopeLabels = {
  lodge: 'Lodge work',
  community: 'Community service',
} as const;

/** Headings for the optional “what volunteers should know” fields, in display order. */
export const volunteerDetailLabels = {
  tasks: 'Tasks',
  physical: 'Physical requirements and accessibility',
  age: 'Age restrictions',
  supplies: 'Supplies or equipment to bring',
  dress: 'What to wear',
  instructions: 'Additional instructions',
} as const;

/** Compact entry point for new members (homepage and Learning Center). */
export const newMemberEntry = {
  title: 'New to the Moose?',
  text: 'Learn how your lodge works, what to expect at your first meeting and how to get involved.',
  action: 'Start here',
  href: '/learn/new-member-orientation/',
} as const;

export const quickLinks = [
  {
    href: '/meetings/',
    title: 'Meetings',
    text: 'Agendas, motions, minutes, and how a meeting is conducted.',
    icon: 'meetings',
  },
  {
    href: '/resources/',
    title: 'Resource Center',
    text: 'General Laws, bylaws, forms, and public legal references.',
    icon: 'book',
  },
  {
    href: '/learn/how-members-may-discuss-lodge-elections/',
    title: 'Election communication',
    text: 'What members may discuss about lodge elections, from Moose International sources.',
    icon: 'ballot',
  },
  {
    href: '/get-involved/',
    title: 'Get Involved',
    text: 'Committees, service, and ways to take part.',
    icon: 'people',
  },
  {
    href: volunteerHoursReporting.guideHref,
    title: 'Volunteer hours',
    text: 'How to log the hours you volunteer with Moose International.',
    icon: 'clock',
  },
] as const;

export function isCurrent(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(href);
}
