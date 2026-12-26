import type {
  ArticleDiagramBinding,
  DiagramBranchData,
  DiagramConnectorData,
  DiagramDefinition,
  DiagramNodeData,
  SequentialStepData,
} from './types';

const generalLaws = {
  text: 'The General Laws, effective August 1, 2025',
  href: 'https://www.mooseintl.org/wp-content/uploads/2025/07/Aug-2025-General-Laws.pdf',
};

const handbook = {
  text: 'Officers’ & Committeemen’s Handbook',
  href: 'https://www.mooseintl.org/wp-content/uploads/2021/06/2023-Officer-Committeemen-Handbook.pdf',
};

export const lodgeGovernanceDiagram: DiagramDefinition & {
  membership: DiagramNodeData;
  board: DiagramNodeData;
  committees: DiagramNodeData;
  connectors: DiagramConnectorData[];
} = {
  id: 'lodge-governance',
  title: 'Lodge governance',
  caption:
    'Membership participates, votes and approves lodge business. The Board of Officers carries Board responsibilities. Committees plan, recommend and carry out authorized work. Not every Board position is chosen in the same way.',
  qualification:
    'The Junior Past President serves by past service. The Administrator serves on satisfactory service. The President appoints committee chairs unless the General Laws name one. Committees report to the Board and the lodge.',
  sources: [
    { ...generalLaws, text: 'General Laws, August 2025, §§35.5, 42.1–42.2' },
    { ...handbook, text: 'Officers’ & Committeemen’s Handbook, pp. 25–26' },
  ],
  membership: {
    id: 'lodge-membership',
    title: 'Lodge membership',
    description: 'Participates, votes and approves lodge business.',
    tone: 'navy',
  },
  board: {
    id: 'board-of-officers',
    title: 'Board of Officers',
    description: 'Board responsibilities, including reports to the membership.',
    tone: 'harbor',
    items: [
      'President',
      'Vice President',
      'Administrator',
      'Treasurer',
      'Chaplain',
      'Junior Past President',
      'Three Trustees',
    ],
    note: 'Not every position is elected in the same manner.',
  },
  committees: {
    id: 'standing-committees',
    title: 'Committees',
    description: 'Plan, recommend and carry out authorized work.',
    tone: 'pine',
    note: 'Presidential committee appointments are distinct from Board responsibilities.',
  },
  connectors: [
    { id: 'membership-elects', label: 'Elects officers', direction: 'down' },
    { id: 'board-reports', label: 'Receives reports', direction: 'up' },
    { id: 'committee-relationships', label: 'Committee relationships', direction: 'down' },
    { id: 'committees-report', label: 'Committees report to the Board and the lodge', direction: 'up' },
  ],
};

export const writtenNewBusinessDiagram: DiagramDefinition & { steps: SequentialStepData[] } = {
  id: 'written-new-business',
  title: 'Written New Business',
  caption: 'A written proposal is referred to the Board of Officers before the membership considers it.',
  qualification: 'A Board report does not guarantee approval or a vote on a particular date.',
  sources: [
    { ...generalLaws, text: 'General Laws, August 2025, §42.8, p. 74' },
    { ...handbook, text: 'Officers’ & Committeemen’s Handbook, pp. 17–18' },
    {
      text: 'Administrator’s Manual, February 2023, pp. 10–11',
      href: 'https://www.mooseintl.org/wp-content/uploads/2023/04/Administrator-Manual-for-Moose-Lodges.pdf',
    },
  ],
  steps: [
    {
      id: 'prepare',
      step: 1,
      title: 'Prepare a written proposal',
      description: 'A member documents an idea.',
      tone: 'navy',
      nextLabel: 'Presented to the lodge',
    },
    {
      id: 'present',
      step: 2,
      title: 'Present under New Business',
      description: 'The proposal is referred to the Board of Officers.',
      tone: 'navy',
      nextLabel: 'Referred for Board consideration',
    },
    {
      id: 'board-considers',
      step: 3,
      title: 'Board considers the proposal',
      description: 'Investigates the details and requirements.',
      tone: 'harbor',
      nextLabel: 'Board reports back',
    },
    {
      id: 'board-reports',
      step: 4,
      title: 'Board reports',
      description: 'At the next regular membership meeting.',
      tone: 'harbor',
      nextLabel: 'Membership considers a decision if needed',
    },
    {
      id: 'membership-consideration',
      step: 5,
      title: 'Membership consideration',
      description: 'Motion, discussion and vote when a membership decision is required.',
      tone: 'pine',
      highlight: true,
    },
  ],
};

export const membershipMeetingDiagram: DiagramDefinition & { steps: SequentialStepData[] } = {
  id: 'membership-meeting',
  title: 'Membership meeting',
  caption:
    'A grouped summary of the standard agenda, not the complete official order of business or the agenda for a particular local meeting.',
  sources: [
    {
      text: 'Lodge General Membership Meeting Agenda, effective May 1, 2021, printed pp. 2–6',
      href: 'https://www.mooseintl.org/wp-content/uploads/2021/03/Lodge-General-Membership-Meeting.pdf',
    },
    { ...generalLaws, text: 'General Laws §42.8' },
  ],
  related: [{ href: '/meetings/written-new-business/', label: 'Written New Business guide' }],
  steps: [
    {
      id: 'opening',
      step: 1,
      title: 'Opening and minutes',
      description: 'Review the previous meeting record.',
      tone: 'navy',
      nextLabel: 'Next on the agenda',
    },
    {
      id: 'finances',
      step: 2,
      title: 'Finances and bills',
      description: 'Financial information and proposed payments.',
      tone: 'navy',
      nextLabel: 'Next on the agenda',
    },
    {
      id: 'correspondence',
      step: 3,
      title: 'Correspondence and reports',
      description: 'Notices and committee updates.',
      tone: 'navy',
      nextLabel: 'Next on the agenda',
    },
    {
      id: 'membership-board',
      step: 4,
      title: 'Membership and Board business',
      description: 'Reports and matters brought before the lodge.',
      tone: 'harbor',
      nextLabel: 'Next on the agenda',
    },
    {
      id: 'unfinished',
      step: 5,
      title: 'Unfinished business',
      description: 'Return to matters still pending.',
      tone: 'navy',
      nextLabel: 'Next on the agenda',
    },
    {
      id: 'new-business',
      step: 6,
      title: 'New Business',
      description: 'Present written proposals for Board referral.',
      tone: 'pine',
      highlight: true,
      href: '/meetings/written-new-business/',
      nextLabel: 'Next on the agenda',
    },
    {
      id: 'closing',
      step: 7,
      title: 'Good of the Order and closing',
      description: 'General remarks and conclusion.',
      tone: 'navy',
    },
  ],
};

export const committeeDecisionDiagram: DiagramDefinition & {
  question: string;
  branches: DiagramBranchData[];
} = {
  id: 'committee-decision',
  title: 'Committee decision-making',
  caption: 'A practical routing aid, not a comprehensive legal decision tree.',
  qualification:
    'Some transactions require membership approval, a special meeting or Moose International authorization, even with an approved plan. A committee cannot spend or bind the lodge merely because it has an approved operating plan.',
  sources: [
    { ...generalLaws, text: 'General Laws §§42.2, 42.8, 43.4' },
    { ...handbook, text: 'Officers’ & Committeemen’s Handbook, pp. 25–26' },
  ],
  related: [
    { href: '/meetings/written-new-business/', label: 'Written New Business' },
    { href: '/learn/committee-startup-guide/', label: 'Committee Startup Guide' },
  ],
  question: 'What does the committee want to do?',
  branches: [
    {
      id: 'routine',
      label: 'Routine planning',
      tone: 'pine',
      node: {
        id: 'routine-planning',
        title: 'Routine planning',
        description: 'Research, brainstorm or prepare a recommendation.',
        tone: 'pine',
      },
      outcome: 'Plan independently without committing resources.',
    },
    {
      id: 'authorized',
      label: 'Within existing approvals',
      tone: 'harbor',
      node: {
        id: 'within-approvals',
        title: 'Within existing approvals',
        description: 'Carry out work already authorized, within its limits.',
        tone: 'harbor',
      },
      outcome: 'Proceed within granted authority.',
    },
    {
      id: 'new-activity',
      label: 'New activity or commitment',
      tone: 'amber',
      node: {
        id: 'new-commitment',
        title: 'New activity or commitment',
        description: 'Change the scope, incur an expense or propose new work.',
        tone: 'amber',
      },
      outcome: 'Obtain required approvals before proceeding.',
    },
  ],
};

export const financialOversightDiagram: DiagramDefinition & {
  administrator: DiagramNodeData;
  treasurer: DiagramNodeData;
  trustees: DiagramNodeData;
  review: DiagramNodeData;
  meeting: DiagramNodeData;
} = {
  id: 'financial-oversight',
  title: 'Financial oversight',
  caption:
    'Financial duties are shared. The Treasurer and the Trustees are parallel controls, not consecutive steps. The Financial Review Committee performs its own review.',
  qualification:
    'Not every bill follows an identical approval process. Reviewing a transaction does not authorize it. The Administrator’s financial report is distinct from the Financial Review Committee’s findings.',
  sources: [{ ...generalLaws, text: 'General Laws, August 2025, §§35.7, 36.3–36.4, 38.1, 40.2 and 43.5' }],
  administrator: {
    id: 'administrator',
    title: 'Administrator',
    description: 'Maintains financial accounts and records.',
    tone: 'navy',
  },
  treasurer: {
    id: 'treasurer',
    title: 'Treasurer',
    description: 'Performs weekly financial inspections.',
    tone: 'harbor',
  },
  trustees: {
    id: 'trustees',
    title: 'Three Trustees',
    description: 'Examine bills and recommend payment.',
    tone: 'harbor',
  },
  review: {
    id: 'financial-review',
    title: 'Financial Review Committee',
    description: 'Performs a separate monthly review of membership and financial records.',
    tone: 'pine',
    items: [
      'Three committee members.',
      'All three sign the report.',
      'Report completed within ten days of the close of the preceding month’s business.',
    ],
  },
  meeting: {
    id: 'membership-meeting',
    title: 'General membership meeting',
    description: 'Receives the Financial Review Committee’s findings at the next general membership meeting.',
    tone: 'navy',
  },
};

export const financialReviewDiagram: DiagramDefinition & {
  review: DiagramNodeData;
  meeting: DiagramNodeData;
} = {
  id: 'financial-review',
  title: 'Monthly Financial Review',
  caption:
    'The Financial Review Committee examines records and reports its findings. This is separate from the Administrator’s financial report.',
  qualification: financialOversightDiagram.qualification,
  sources: financialOversightDiagram.sources,
  related: [{ href: '/learn/lodge-finances/#financial-oversight-diagram', label: 'Lodge finances overview' }],
  review: financialOversightDiagram.review,
  meeting: financialOversightDiagram.meeting,
};

export const oneMooseDiagram: DiagramDefinition & {
  lodge: DiagramNodeData;
  chapter: DiagramNodeData;
  legion: DiagramNodeData;
  council: DiagramNodeData;
} = {
  id: 'one-moose',
  title: 'Understanding One Moose',
  caption: 'Eligible degree holders from both programs can serve together through a Council of Higher Degrees.',
  qualification:
    'These are membership relationships and optional paths to service. Additional memberships do not provide extra votes in lodge business. The Chapter and Legion are not organizational departments reporting to the lodge.',
  sources: [
    { ...generalLaws, text: 'The General Laws, August 1, 2025, Article VI, §§33.5 and 42.1' },
    {
      text: 'Women of the Moose Chapter General Laws, August 1, 2026',
      href: 'https://www.mooseintl.org/wp-content/uploads/2026/12/WOTM-General-Laws-2026.pdf',
    },
    {
      text: 'Moose Legion and Higher Degrees',
      href: 'https://www.mooseintl.org/moose-legion-higher-degrees/',
    },
  ],
  related: [
    { href: '/learn/women-of-the-moose/', label: 'Women of the Moose' },
    { href: '/learn/moose-legion-membership/', label: 'Moose Legion' },
    { href: '/learn/higher-degrees-and-recognition/', label: 'Higher Degrees' },
  ],
  lodge: {
    id: 'lacey-lodge',
    title: 'Lacey Lodge #1907',
    description: 'One Moose. Equal lodge membership rights for women and men.',
    tone: 'navy',
  },
  chapter: {
    id: 'chapter',
    title: 'Women of the Moose',
    description: 'Chapter #2230',
    tone: 'pine',
    href: '/learn/women-of-the-moose/',
  },
  legion: {
    id: 'legion',
    title: 'Moose Legion',
    description: 'Higher-degree program',
    tone: 'harbor',
    href: '/learn/moose-legion-membership/',
  },
  council: {
    id: 'council',
    title: 'Council of Higher Degrees',
    description: 'Eligible degree holders from both programs can serve together.',
    tone: 'navy',
    href: '/learn/higher-degrees-and-recognition/',
  },
};

export const volunteerParticipationDiagram: DiagramDefinition & {
  siteSteps: SequentialStepData[];
  mooseSteps: SequentialStepData[];
} = {
  id: 'volunteer-participation',
  title: 'Volunteer participation',
  caption: 'Finding and doing the work, then reporting hours, happen in two systems.',
  qualification:
    'Members can volunteer without signing up on 1907.fyi. A committee seat is not required. 1907.fyi does not record, submit or confirm official Moose International volunteer hours.',
  sources: [
    {
      text: '2026 Fraternal Recognition Program — Volunteer Hours',
      href: 'https://www.mooseintl.org/wp-content/uploads/2026/01/2026-Fraternal-Recognition-Program-Volunteer-Hours.pdf',
    },
    { href: '/learn/volunteer-hours/', text: 'How to log your volunteer hours' },
  ],
  related: [{ href: '/learn/volunteer-hours/', label: 'How to log your volunteer hours' }],
  siteSteps: [
    {
      id: 'find',
      step: 1,
      title: 'Find an opportunity',
      description: 'See what help is needed.',
      tone: 'navy',
      nextLabel: 'Sign up when a commitment is needed',
    },
    {
      id: 'signup',
      step: 2,
      title: 'Sign up for a commitment when applicable',
      description: 'A sign-up is optional for some help and is not a record of hours.',
      tone: 'navy',
      nextLabel: 'Volunteer and help',
    },
    { id: 'help', step: 3, title: 'Volunteer and help', description: 'Do the work you agreed to do.', tone: 'pine' },
  ],
  mooseSteps: [
    {
      id: 'report-hours',
      step: 4,
      title: 'Report actual volunteer hours',
      description: 'Use My Membership Record or the official Moose Membership app.',
      tone: 'harbor',
    },
  ],
};

export const diagrams = {
  lodgeGovernance: lodgeGovernanceDiagram,
  writtenNewBusiness: writtenNewBusinessDiagram,
  membershipMeeting: membershipMeetingDiagram,
  committeeDecision: committeeDecisionDiagram,
  financialOversight: financialOversightDiagram,
  financialReview: financialReviewDiagram,
  oneMoose: oneMooseDiagram,
  volunteerParticipation: volunteerParticipationDiagram,
} as const;

/** Article pages that render a registry diagram. Organization and volunteer placements are explicit in their routes. */
export const articleDiagramBindings: ArticleDiagramBinding[] = [
  {
    slug: 'written-new-business',
    diagramId: 'written-new-business',
    placement: 'lead',
    heading: 'Written New Business process',
  },
  {
    slug: 'general-membership-meetings',
    diagramId: 'membership-meeting',
    placement: 'after-schedule',
    heading: 'Standard meeting agenda',
  },
  {
    slug: 'committee-authority',
    diagramId: 'committee-decision',
    placement: 'lead',
    heading: 'Committee decision routing',
  },
  {
    slug: 'lodge-finances',
    diagramId: 'financial-oversight',
    placement: 'lead',
    heading: 'Financial oversight',
  },
  {
    slug: 'financial-review-guide',
    diagramId: 'financial-review',
    placement: 'lead',
    heading: 'Monthly Financial Review',
  },
  {
    slug: 'understanding-one-moose',
    diagramId: 'one-moose',
    placement: 'lead',
    heading: 'Membership relationships',
  },
  {
    slug: 'volunteer-hours',
    diagramId: 'volunteer-participation',
    placement: 'lead',
    heading: 'Volunteer participation',
  },
];

export function diagramsForArticle(slug: string, placement?: ArticleDiagramBinding['placement']) {
  return articleDiagramBindings.filter(
    (binding) => binding.slug === slug && (placement ? binding.placement === placement : true),
  );
}

export const intendedDiagramPages = [
  { path: '/learn/organization/', diagramId: 'lodge-governance' },
  { path: '/meetings/written-new-business/', diagramId: 'written-new-business' },
  { path: '/meetings/general-membership-meetings/', diagramId: 'membership-meeting' },
  { path: '/learn/committee-authority/', diagramId: 'committee-decision' },
  { path: '/learn/lodge-finances/', diagramId: 'financial-oversight' },
  { path: '/learn/financial-review-guide/', diagramId: 'financial-review' },
  { path: '/learn/understanding-one-moose/', diagramId: 'one-moose' },
  { path: '/volunteer/', diagramId: 'volunteer-participation' },
  { path: '/learn/volunteer-hours/', diagramId: 'volunteer-participation' },
] as const;
