import { mission } from './brand';
import type { ArticleSection, EventCategory, ResourceCategory } from './schemas';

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

export const values = [
  { title: 'Inform', text: 'Point members to official sources and current lodge information.' },
  { title: 'Educate', text: 'Explain how membership, meetings, and elections work, without inventing rules.' },
  { title: 'Connect', text: 'Make community news, events, and service opportunities easy to find.' },
  { title: 'Participate', text: 'Help members prepare for meetings, committees, and elections.' },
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
  { href: '/elections/', label: 'Elections', description: 'The 2027 election, positions, nominations, and the election calendar.' },
  { href: '/get-involved/', label: 'Get Involved', description: 'Committees, volunteer work, community service, and participation.' },
  { href: '/about/', label: 'About', description: 'Purpose, independence, editorial standards, and privacy.' },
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
  { href: '/account/', label: 'Account', description: 'Sign in with Google for write actions and admin tools. Public reading does not require an account.' },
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
    lede: 'Orientation and reference material for members. Pages that depend on official rules stay unpublished until those rules are checked.',
  },
  meetings: {
    href: '/meetings/',
    label: 'Meetings',
    lede: 'How lodge meetings are organized. Procedure pages are published only after they are checked against official sources.',
  },
  elections: {
    href: '/elections/',
    label: 'Elections',
    lede: 'A place for the 2027 lodge election once dates, eligibility, and procedures are verified. This site will not estimate those dates.',
  },
  'get-involved': {
    href: '/get-involved/',
    label: 'Get Involved',
    lede: 'Committees, service, and volunteer requests. Helping does not require a committee seat. Real listings are added when the details are verified.',
  },
  about: {
    href: '/about/',
    label: 'About',
    lede: 'Why this website exists, who it is not, and how its editors handle corrections and privacy.',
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
    title: 'New member orientation',
    summary: 'A guided introduction for members who are just getting started.',
  },
  {
    slug: 'membership-rights-and-responsibilities',
    title: 'Membership rights and responsibilities',
    summary: 'What members can expect, and what is asked of them, once the official text is checked.',
  },
  {
    slug: 'understanding-lodge-officers',
    title: 'Understanding Lodge Officers',
    summary: 'What each lodge officer is responsible for, taken from the General Laws.',
  },
  {
    slug: 'officer-responsibilities',
    title: 'Officer responsibilities',
    summary: 'The duties attached to each officer role, taken from official sources.',
  },
  {
    slug: 'officer-training',
    title: 'Officer training',
    summary: 'Training material for members who hold or may hold an office.',
  },
  {
    slug: 'committee-leadership',
    title: 'Committee leadership',
    summary: 'How committee chairs prepare, report, and hand work back to the lodge.',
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
    title: 'General membership meetings',
    summary: 'What a membership meeting is for, and where the notice and agenda come from.',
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

export const electionTopics: Topic[] = [
  {
    slug: 'election-2027',
    title: '2027 election information',
    summary: 'The verified notice, dates, and instructions for the 2027 officer election.',
  },
  {
    slug: 'officer-positions',
    title: 'Officer positions',
    summary: 'The offices the lodge elects, described from an official source.',
  },
  {
    slug: 'eligibility-requirements',
    title: 'Eligibility requirements',
    summary: 'Who may run or serve, after the requirements are checked.',
  },
  {
    slug: 'nomination-procedures',
    title: 'Nomination procedures',
    summary: 'How nominations are opened, made, and closed.',
  },
  {
    slug: 'election-procedures',
    title: 'Election procedures',
    summary: 'How the vote is conducted once the official procedure is confirmed.',
  },
  {
    slug: 'election-calendar',
    title: 'Election calendar',
    summary: 'Nomination, notice, and election dates taken from the official calendar.',
  },
];

export const involvementTopics: Topic[] = [
  {
    slug: 'committees',
    title: 'Committees',
    summary: 'Committees a member can join, listed when the roster and charge are verified.',
  },
  {
    slug: 'volunteer-opportunities',
    title: 'Volunteer opportunities',
    summary: 'Current requests for help. Nothing is listed until the details are confirmed.',
  },
  {
    slug: 'community-service',
    title: 'Community service',
    summary: 'Service the lodge undertakes in the community, described from verified notices.',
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
  elections: electionTopics,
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
    empty: 'Local bylaws will be linked here after an official copy is verified. Unofficial versions are not published.',
  },
  {
    id: 'forms',
    title: 'Official forms',
    empty: 'Official forms will be linked here. Blank templates are not invented on this site.',
  },
  {
    id: 'handbooks',
    title: 'Officer handbooks',
    empty: 'Officer handbooks will be linked here when an official edition is available to members.',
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
  open: 'Open',
  filled: 'Filled',
  completed: 'Completed',
  cancelled: 'Cancelled',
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
    href: '/elections/',
    title: 'Elections',
    text: 'Positions, nominations, and the 2027 election, once verified.',
    icon: 'ballot',
  },
  {
    href: '/get-involved/',
    title: 'Get Involved',
    text: 'Committees, service, and ways to take part.',
    icon: 'people',
  },
] as const;

export function isCurrent(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(href);
}
