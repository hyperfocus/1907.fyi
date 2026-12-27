import { mission } from './brand';
import type { AnnouncementCategory, ArticleSection, EventCategory, ResourceCategory } from './schemas';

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

export const ourLodge = {
  href: '/our-lodge/',
  label: 'Our Lodge',
  description: 'Discover Lacey’s history, meet its leadership, and explore how the Lodge, Chapter and Moose Legion work together.',
};

/** Desktop header and footer navigation. Labels match the mobile bottom bar and More menu. */
export const primaryNav: NavItem[] = [
  { href: '/calendar/', label: 'Calendar', description: 'Official lodge business, social events, volunteer opportunities, committee activities, and other events.' },
  ourLodge,
  { href: '/learn/', label: 'Learn', description: 'Orientation, responsibilities, training, and frequently asked questions.' },
  { href: '/meetings/', label: 'Meetings', description: 'Agendas, motions, minutes, quorum, and meeting conduct.' },
  { href: '/get-involved/', label: 'Get Involved', description: 'Committees, volunteer opportunities, and sharing your skills.' },
  { href: '/resources/', label: 'Resources', description: 'General Laws, Social Quarters rules, handbooks, and New Jersey references.' },
];

/** Shared by the desktop disclosure and mobile More menu. */
export const secondaryNav: NavItem[] = [
  { href: '/updates/', label: 'Updates', description: 'Current and past spotlights, announcements and community news.' },
  { href: '/about/', label: 'About', description: 'Purpose, independence, editorial standards, privacy, and terms.' },
];

export const bottomNav = [
  { href: '/', label: 'Home', icon: 'home' },
  { href: '/calendar/', label: 'Calendar', icon: 'calendar' },
  { href: '/learn/', label: 'Learn', icon: 'learn' },
  { href: '/get-involved/', label: 'Get Involved', icon: 'people' },
] as const;

/**
 * Compact rows in the mobile More menu. Destinations already in the bottom bar or the header
 * (Search, My 1907 and Notifications icons) are left out.
 */
export const moreNav: Pick<NavItem, 'href' | 'label'>[] = [
  ...primaryNav.filter((item) => !bottomNav.some((bottom) => bottom.href === item.href)),
  ...secondaryNav,
  { href: '/install/', label: 'Install the app' },
].map(({ href, label }) => ({ href, label }));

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
    slug: 'understanding-one-moose',
    title: 'Understanding One Moose',
    summary: 'How women and men share equal lodge rights, and what separate Chapter and Legion memberships add.',
  },
  {
    slug: 'moose-glossary',
    title: 'Moose terms and definitions',
    summary: 'Plain definitions of Moose organization names, officer titles, meeting terms and charitable programs.',
  },
  {
    slug: 'membership-rights-and-responsibilities',
    title: 'What can I do as a lodge member?',
    summary: 'Learn how to participate in meetings, bring forward an idea, vote on lodge business, volunteer and support your community.',
  },
  {
    slug: 'managing-your-moose-membership',
    title: 'Manage your Moose membership',
    summary: 'Renew dues, view your card, update your address and access your official account.',
  },
  {
    slug: 'membership-changes',
    title: 'Transfers, reinstatement and life membership',
    summary: 'Move or restore membership, preserve service history or obtain life membership.',
  },
  {
    slug: 'sponsoring-a-new-member',
    title: 'Joining the Moose and sponsoring a member',
    summary: 'Understand eligibility, sponsorship, applications and enrollment.',
  },
  {
    slug: 'moose-member-benefits',
    title: 'Moose member benefits and rewards',
    summary: 'Find official discount programs and Moose Rewards.',
  },
  {
    slug: 'moose-charities-and-mission',
    title: 'Moose Charities, Mooseheart and Moosehaven',
    summary: 'The fraternity’s charitable mission, what each organization does and ways members can support it.',
  },
  {
    slug: 'women-of-the-moose',
    title: 'Women of the Moose and Lacey Chapter #2230',
    summary: 'How to join the Chapter, what its dues cover, who leads it and how members support Mooseheart and Moosehaven.',
  },
  {
    slug: 'moose-legion-membership',
    title: 'Moose Legion and the lodge committee',
    summary: 'How to join the Degree of Service, how a Legion jurisdiction works and which Celebration events you can attend together.',
  },
  {
    slug: 'higher-degrees-and-recognition',
    title: 'Higher degrees and recognition',
    summary: 'Recognize the blue and gold blazers, understand Chapter honors and see how a Council of Higher Degrees works.',
  },
  {
    slug: 'social-quarters',
    title: 'Social Quarters rules',
    summary: 'The 18 Moose International rules for the social quarters: guests, purchases, minors, conduct, smoking, weapons and hearings.',
  },
  {
    slug: 'volunteer-hours',
    title: 'How to log your volunteer hours',
    summary: 'Why logging hours with Moose International matters, how to log them on the website or app, and which activity type to choose.',
  },
  {
    slug: 'lodge-history-and-corporate-structure',
    title: 'Lacey lodge history and corporate structure',
    summary: 'The 1978 incorporation, original Trustees, state corporate filings and how corporate titles relate to lodge officer roles.',
  },
  {
    slug: 'organization',
    title: 'How the lodge is organized',
    summary: 'An organization chart and directory showing who elects, who appoints and where reports go.',
  },
  {
    slug: 'leadership-directory',
    title: 'Lodge leadership',
    summary: 'Meet the people who serve the lodge, what each role handles, and the official Moose University pathway for it.',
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
    slug: 'planning-lodge-events',
    title: 'Planning a lodge event',
    summary: 'Turn an idea into an approved, staffed and organized lodge event, from the proposal to the final report.',
  },
  {
    slug: 'organizing-community-service',
    title: 'Organizing a community service project',
    summary: 'Plan a project through the lodge, support volunteers, obtain approvals and report what was accomplished.',
  },
  {
    slug: 'raising-member-concerns',
    title: 'Raising and resolving member concerns',
    summary: 'Ask a question, offer a proposal, request records or raise a conduct or compliance concern the right way.',
  },
  {
    slug: 'lodge-finances',
    title: 'Understanding Lodge Finances',
    summary: 'How lodge funds are received, recorded and spent, and how members and officers share responsibility.',
  },
  {
    slug: 'understanding-financial-reports',
    title: 'How to Read Lodge Financial Reports',
    summary: 'Understand the balance sheet, profit and loss, budget and supporting records.',
  },
  {
    slug: 'financial-review-guide',
    title: 'Understanding the Monthly Financial Review',
    summary: 'Learn who performs the review, what they examine and when they report the findings.',
  },
  {
    slug: 'lodge-fundraising',
    title: 'Planning and accounting for a lodge fundraiser',
    summary: 'Tell lodge revenue from charitable fundraising, find the approvals needed and account for the results.',
  },
  {
    slug: 'frequently-asked-questions',
    title: 'Frequently asked questions',
    summary: 'Answers about this website: accounts, the calendar, elections, drafts and corrections.',
  },
  {
    slug: 'printing-articles',
    title: 'Printing an article',
    summary: 'Print a clean copy that includes the title, labels, dates, and sources.',
  },
  {
    slug: 'printable-reference-guides',
    title: 'Printable reference guides',
    summary: 'Seven one-topic references to print and keep, from meetings and quorum to membership services.',
  },
];

export const meetingTopics: Topic[] = [
  {
    slug: 'general-membership-meetings',
    title: 'Your first general membership meeting',
    summary: 'Follow the agenda, know when to speak, and see how an idea reaches the floor.',
  },
  {
    slug: 'written-new-business',
    title: 'Written New Business',
    summary: 'How a member puts a written item on the agenda for New Business.',
  },
  {
    slug: 'quorum-requirements',
    title: 'Quorum requirements',
    summary: 'How many members must be present before the meeting can act.',
  },
  {
    slug: 'special-meetings',
    title: 'Special membership meetings',
    summary: 'How to request a special meeting, how notice works, and what business may be considered.',
  },
  {
    slug: 'board-of-officers-meetings',
    title: 'Board of Officers meetings',
    summary: 'How officer meetings differ from meetings of the lodge membership.',
  },
  {
    slug: 'meeting-agendas',
    title: 'Meeting agendas',
    summary: 'What belongs on an agenda and how members can read it before they vote.',
  },
  {
    slug: 'motions-and-voting',
    title: 'Motions and voting',
    summary: 'How a proposal gets before the meeting and how a vote is taken.',
  },
  {
    slug: 'meeting-minutes',
    title: 'Financial records and meeting minutes',
    summary: 'What minutes record, which financial records and minutes members may view, and how to ask in writing.',
  },
  {
    slug: 'parliamentary-procedure',
    title: 'Parliamentary procedure',
    summary: 'Where the lodge’s parliamentary authority comes from, and how to read it.',
  },
  {
    slug: 'meeting-conduct',
    title: 'Meeting conduct',
    summary: 'Expectations for debate, recognition, and orderly participation.',
  },
];

export const involvementTopics: Topic[] = [
  {
    slug: 'local-volunteer-initiatives',
    title: 'Ways to Help at Lacey Moose Lodge 1907',
    summary: 'Local initiatives and practical ways to share skills, participate and suggest projects.',
  },
  {
    slug: 'committees',
    title: 'Committees',
    summary: 'Search the eleven standing committees by interest and read a sourced profile of each.',
  },
  {
    slug: 'community-service',
    title: 'How Lacey members helped local organizations in 2021',
    summary: 'A 2021 barbecue where members presented checks and collected food for the Lacey Food Bank.',
  },
];

export interface TopicGroup {
  id: string;
  title: string;
  /** Slugs from `learningTopics` or `meetingTopics`. */
  slugs: string[];
  more?: { href: string; label: string };
}

/**
 * Learning Center themes, in display order. Every learning topic appears in exactly one group.
 * The seven quick references are reached through the printable guides hub, not listed here.
 */
export const learningTopicGroups: TopicGroup[] = [
  {
    id: 'membership',
    title: 'Membership',
    slugs: [
      'new-member-orientation',
      'understanding-one-moose',
      'moose-glossary',
      'membership-rights-and-responsibilities',
      'managing-your-moose-membership',
      'membership-changes',
      'sponsoring-a-new-member',
      'moose-member-benefits',
      'moose-charities-and-mission',
      'women-of-the-moose',
      'moose-legion-membership',
      'higher-degrees-and-recognition',
      'social-quarters',
      'volunteer-hours',
    ],
  },
  {
    id: 'meetings',
    title: 'Meetings & participation',
    slugs: [
      'general-membership-meetings',
      'written-new-business',
      'raising-member-concerns',
      'special-meetings',
      'quorum-requirements',
      'how-members-may-discuss-lodge-elections',
    ],
    more: { href: '/meetings/', label: 'All meeting guides' },
  },
  {
    id: 'committees-officers',
    title: 'Committee & officer guidance',
    slugs: [
      'lodge-history-and-corporate-structure',
      'organization',
      'leadership-directory',
      'officer-responsibilities',
      'officer-training',
      'committee-leadership',
      'committee-startup-guide',
      'committee-authority',
      'committee-templates',
      'planning-lodge-events',
      'organizing-community-service',
    ],
  },
  {
    id: 'finances',
    title: 'Lodge finances & oversight',
    slugs: ['lodge-finances', 'understanding-financial-reports', 'financial-review-guide', 'lodge-fundraising'],
  },
  {
    id: 'site-help',
    title: 'Site help & printable references',
    slugs: ['how-to-use-this-site', 'how-we-label-information', 'frequently-asked-questions', 'printing-articles', 'printable-reference-guides'],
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
}

/** Resource Center groups, in display order. A group with no published resource is not shown. */
export const resourceGroups: ResourceGroup[] = [
  { id: 'general-laws', title: 'Moose International General Laws' },
  { id: 'social-quarters', title: 'Social Quarters rules' },
  { id: 'bylaws', title: 'Lodge bylaws' },
  { id: 'forms', title: 'Official forms and meeting agendas' },
  { id: 'handbooks', title: 'Handbooks and manuals' },
  { id: 'training', title: 'Training and orientation' },
  { id: 'new-jersey', title: 'New Jersey nonprofit resources' },
  { id: 'parliamentary', title: 'Parliamentary authority' },
];

/** Resource pages that list several official documents rather than describing one. Shown first in their group. */
/** The short printable references linked from /learn/printable-reference-guides/. */
export function isQuickReference(slug: string): boolean {
  return slug.endsWith('-quick-reference');
}

export const resourceDirectorySlugs = ['official-forms', 'officer-handbooks', 'training-resources'] as const;

export const eventCategoryLabels: Record<EventCategory, string> = {
  official: 'Official lodge business',
  social: 'Social event',
  volunteer: 'Volunteer opportunity',
  committee: 'Committee activity',
  other: 'Other event',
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

/** Curated links to existing guides, in reading order on the Our Lodge page. */
export const lodgeGuides = [
  {
    title: 'History and leadership',
    links: [
      { slug: 'lodge-history-and-corporate-structure', label: 'Lodge history and corporate structure' },
      { slug: 'leadership-directory', label: 'Leadership directory' },
      { slug: 'officer-responsibilities', label: 'Board roles and responsibilities' },
      { slug: 'organization', label: 'Organization chart' },
      { slug: 'board-of-officers-meetings', label: 'Board of Officers meetings' },
      { slug: 'officer-training', label: 'Officer training' },
    ],
  },
  {
    title: 'Lodge, Chapter and Legion',
    links: [
      { slug: 'understanding-one-moose', label: 'Understanding One Moose' },
      { slug: 'women-of-the-moose', label: 'Women of the Moose and Lacey Chapter #2230' },
      { slug: 'moose-legion-membership', label: 'Moose Legion' },
      { slug: 'higher-degrees-and-recognition', label: 'Higher degrees and recognition' },
    ],
  },
] as const;

export const quickLinks = [
  {
    href: '/learn/leadership-directory/',
    title: 'Leadership directory',
    text: 'Meet Lacey’s officers and see who handles what.',
    icon: 'account',
  },
  {
    href: '/meetings/',
    title: 'Meetings',
    text: 'Agendas, motions, minutes, and how a meeting is conducted.',
    icon: 'meetings',
  },
  {
    href: '/resources/',
    title: 'Resource Center',
    text: 'General Laws, Social Quarters rules, handbooks, and public legal references.',
    icon: 'book',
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
  if (href === '/get-involved/' && pathname.startsWith('/volunteer/')) return true;
  return pathname === href || pathname.startsWith(href);
}
