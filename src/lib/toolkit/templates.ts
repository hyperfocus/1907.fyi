/**
 * The committee template library. Each template is defined once here and rendered as a
 * printable web page, a Word-compatible RTF file and a plain-text file. Templates are
 * recommended practice from this site, never Moose International forms.
 */

export const toolkitHrefs = {
  guide: '/learn/committee-startup-guide/',
  authority: '/learn/committee-authority/',
  templates: '/learn/committee-templates/',
  printAll: '/learn/committee-templates/print/',
} as const;

/** Review dates for the template pages. The few rules they mention were checked against the cited sources. */
export const templateDates = { pubDate: '2026-12-20', updatedDate: '2026-12-20', verifiedDate: '2026-12-20' } as const;

export const templateNotice =
  'Recommended template from 1907.fyi, an independent educational website. It is not a Moose International form and does not replace official forms, minutes or lodge procedures. Adapt it to your committee.';

export const recordsNotice =
  'Do not record Application Review investigations or findings, Financial Review records, executive session matters, or personal member information such as addresses, phone numbers, health or financial details. Committee planning documents are not official minutes, reports, appointments or decisions of the lodge.';

export interface TemplateField {
  label: string;
  hint?: string;
  /** Writing lines to leave for the answer. */
  lines?: number;
}

export type TemplateBlock =
  | { kind: 'fields'; fields: TemplateField[] }
  | { kind: 'checklist'; items: string[] }
  | { kind: 'table'; caption: string; columns: string[]; rows: number }
  | { kind: 'prompts'; items: string[] }
  | { kind: 'note'; text: string };

export interface TemplateSection {
  heading: string;
  intro?: string;
  blocks: TemplateBlock[];
}

export interface CommitteeTemplate {
  slug: string;
  title: string;
  /** What the template records. Shown in the library and as the page description. */
  purpose: string;
  useWhen: string;
  /** Show the records notice at the top of the template. */
  records: boolean;
  /** Published guidance this template builds on. */
  guidance: { label: string; href: string }[];
  sections: TemplateSection[];
}

const header: TemplateSection = {
  heading: 'About this document',
  blocks: [
    {
      kind: 'fields',
      fields: [
        { label: 'Committee' },
        { label: 'Prepared by (name or role)' },
        { label: 'Date' },
      ],
    },
  ],
};

export const committeeTemplates: CommitteeTemplate[] = [
  {
    slug: 'committee-charter',
    title: 'Committee charter',
    purpose: 'Record the committee’s mission, objectives, scope, authority and responsibilities in one place.',
    useWhen: 'When a committee starts, when a new chair is appointed, or when the Board of Officers changes what the committee is asked to do.',
    records: false,
    guidance: [
      { label: 'Committee Startup Guide: purpose, direction and authority', href: `${toolkitHrefs.guide}#1-understand-the-purpose-and-responsibilities` },
      { label: 'What can a committee decide?', href: toolkitHrefs.authority },
    ],
    sections: [
      header,
      {
        heading: 'Committee basics',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Type', hint: 'Standing committee, special committee or activity group, as the lodge designated it.' },
              { label: 'Chair appointed by and on', hint: 'For example, the President at the first regular meeting after installation.' },
              { label: 'Term or end date', hint: 'Standing committees continue; a special committee ends when its final report is presented.' },
            ],
          },
        ],
      },
      {
        heading: 'Purpose',
        blocks: [
          {
            kind: 'fields',
            fields: [{ label: 'Our purpose in one or two sentences', hint: 'For a standing committee, start from its profile on 1907.fyi and the General Laws.', lines: 3 }],
          },
        ],
      },
      {
        heading: 'Direction from lodge leadership',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Goals the President and Board of Officers set for this committee', lines: 3 },
              { label: 'Where and when that direction was given', hint: 'For example, a Board meeting date or a conversation with the President.' },
            ],
          },
        ],
      },
      {
        heading: 'Objectives for the year',
        blocks: [{ kind: 'table', caption: 'Objectives', columns: ['Objective', 'How we will know it is done', 'Target date'], rows: 4 }],
      },
      {
        heading: 'Scope',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Included in our work', lines: 2 },
              { label: 'Outside our work', lines: 2 },
            ],
          },
        ],
      },
      {
        heading: 'Authority',
        intro:
          'A committee’s authority is limited to what the General Laws, the Board of Officers and the lodge membership have granted. Record where each grant came from.',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'We may decide on our own', hint: 'Routine planning and work within plans already approved.', lines: 2 },
              { label: 'Needs Board of Officers consideration', lines: 2 },
              { label: 'Needs membership approval', hint: 'Note whether a regular or special meeting is required (General Laws §43.4).', lines: 2 },
              { label: 'Needs Moose International authorization', hint: 'Such as a Chief Compliance Officer dispensation (General Laws §43.3, §43.4).', lines: 2 },
              { label: 'Approved budget or spending, and who approved it', lines: 2 },
            ],
          },
        ],
      },
      {
        heading: 'Responsibilities',
        blocks: [
          { kind: 'table', caption: 'Responsibilities', columns: ['Role', 'Responsibilities'], rows: 5 },
          { kind: 'note', text: 'List roles and responsibilities. Keep personal contact details out of shared copies.' },
        ],
      },
      {
        heading: 'Meetings and reporting',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'We meet', hint: 'For example, monthly on the second Tuesday.' },
              { label: 'We report to', hint: 'For example, the Board of Officers and the lodge.' },
              { label: 'How often and in what form' },
            ],
          },
        ],
      },
      {
        heading: 'Review',
        blocks: [
          {
            kind: 'fields',
            fields: [{ label: 'Shared with the President or Board on' }, { label: 'Next review' }],
          },
        ],
      },
    ],
  },
  {
    slug: 'startup-checklist',
    title: 'Startup checklist',
    purpose: 'Work through the steps to get a new or newly led committee running.',
    useWhen: 'In the first weeks after a chair is appointed.',
    records: false,
    guidance: [
      { label: 'Committee Startup Guide: the ten steps', href: `${toolkitHrefs.guide}#start-here` },
      { label: 'Committee Startup Guide: recruiting members', href: `${toolkitHrefs.guide}#4-recruit-members-and-identify-skills` },
    ],
    sections: [
      header,
      {
        heading: 'Before the first meeting',
        blocks: [
          {
            kind: 'checklist',
            items: [
              'Confirm the appointment, the committee’s type and the term with the President.',
              'Ask the President and Board of Officers what goals and objectives they set for the committee this year.',
              'Read the committee’s profile and the General Laws sections it cites.',
              'Find out what is already approved, including any budget, and what still needs approval.',
              'Get the previous chair’s handoff notes and open items, if there are any.',
              'Check which records are confidential for this committee and how the lodge keeps them.',
              'List the skills and help the committee will need.',
              'Invite members to the first meeting.',
            ],
          },
        ],
      },
      {
        heading: 'At the first meeting',
        blocks: [
          {
            kind: 'checklist',
            items: [
              'Share the committee’s purpose and the direction from lodge leadership.',
              'Explain what the committee may decide and what needs approval.',
              'Learn members’ skills, interests and availability.',
              'Agree on two to four priorities for the year.',
              'Agree who does what, and how often the committee meets and reports.',
              'Record action items with an owner and a due date.',
            ],
          },
        ],
      },
      {
        heading: 'In the first month',
        blocks: [
          {
            kind: 'checklist',
            items: [
              'Draft the committee charter.',
              'Draft the annual operating plan, with activities, resources and expected costs.',
              'Bring the plan, and anything else that needs approval, to the right body.',
              'Set the meeting and reporting schedule.',
              'Start the action item register.',
              'Give the first report when the President or lodge asks for it.',
            ],
          },
        ],
      },
      {
        heading: 'Every month',
        blocks: [
          {
            kind: 'checklist',
            items: [
              'Hold the committee meeting and keep notes.',
              'Review action items and progress on objectives.',
              'Prepare the monthly committee report.',
              'Remind volunteers to log their own hours with Moose International.',
            ],
          },
        ],
      },
    ],
  },
  {
    slug: 'initial-meeting-agenda',
    title: 'Initial meeting agenda',
    purpose: 'Run a first meeting that sets priorities, responsibilities and a meeting cadence.',
    useWhen: 'For the committee’s first meeting under a new chair.',
    records: false,
    guidance: [{ label: 'Committee Startup Guide: the first meeting', href: `${toolkitHrefs.guide}#6-hold-the-first-meeting` }],
    sections: [
      {
        heading: 'Meeting details',
        blocks: [{ kind: 'fields', fields: [{ label: 'Committee' }, { label: 'Date and time' }, { label: 'Place' }, { label: 'Called by' }] }],
      },
      {
        heading: 'Agenda',
        blocks: [
          {
            kind: 'prompts',
            items: [
              'Welcome and introductions (10 minutes). Each person shares what they enjoy and what skills they bring.',
              'Purpose and direction (10 minutes). The committee’s purpose and the goals lodge leadership set for it.',
              'What we can decide (10 minutes). What is already approved, and what needs the Board of Officers, the membership or Moose International.',
              'Skills and availability (10 minutes). Who can help with what, and when.',
              'Priorities for the year (20 minutes). Agree on two to four.',
              'Roles and responsibilities (10 minutes).',
              'Meeting cadence and reporting (5 minutes). How often we meet, and when and to whom we report.',
              'Action items and next meeting (5 minutes).',
            ],
          },
        ],
      },
      {
        heading: 'Decisions and action items',
        blocks: [
          { kind: 'table', caption: 'Action items', columns: ['Action', 'Owner', 'Due'], rows: 5 },
          { kind: 'fields', fields: [{ label: 'Next meeting' }] },
        ],
      },
    ],
  },
  {
    slug: 'recurring-meeting-agenda',
    title: 'Recurring meeting agenda',
    purpose: 'Keep regular committee meetings short and focused.',
    useWhen: 'For each regular committee meeting.',
    records: false,
    guidance: [{ label: 'Committee Startup Guide: meeting and reporting schedule', href: `${toolkitHrefs.guide}#9-set-the-meeting-and-reporting-schedule` }],
    sections: [
      {
        heading: 'Meeting details',
        blocks: [{ kind: 'fields', fields: [{ label: 'Committee' }, { label: 'Date and time' }, { label: 'Place' }] }],
      },
      {
        heading: 'Agenda',
        blocks: [
          {
            kind: 'prompts',
            items: [
              'Call to order and attendance.',
              'Action items from the last meeting: done, in progress or stuck.',
              'Progress on this year’s objectives.',
              'Upcoming activities and volunteer needs.',
              'Items that need approval: what to bring to the Board of Officers or the lodge.',
              'New ideas to develop into a project proposal.',
              'What goes in the next report.',
              'New action items.',
              'Next meeting.',
            ],
          },
          { kind: 'fields', fields: [{ label: 'Other items', lines: 3 }] },
        ],
      },
    ],
  },
  {
    slug: 'meeting-notes',
    title: 'Meeting notes',
    purpose: 'Capture discussions, recommendations and action items from a committee meeting.',
    useWhen: 'During or right after each committee meeting.',
    records: true,
    guidance: [
      { label: 'Committee Startup Guide: the first meeting', href: `${toolkitHrefs.guide}#6-hold-the-first-meeting` },
      { label: 'Meeting minutes', href: '/meetings/meeting-minutes/' },
    ],
    sections: [
      {
        heading: 'Meeting details',
        blocks: [
          {
            kind: 'fields',
            fields: [{ label: 'Committee' }, { label: 'Date' }, { label: 'Place' }, { label: 'Attendance', hint: 'A count, or names if your lodge prefers.' }, { label: 'Notes taken by' }],
          },
        ],
      },
      {
        heading: 'Discussion',
        blocks: [{ kind: 'table', caption: 'Discussion', columns: ['Topic', 'Summary'], rows: 5 }],
      },
      {
        heading: 'Decisions within the committee’s authority',
        blocks: [{ kind: 'table', caption: 'Decisions', columns: ['Decision', 'Which approval or grant it falls under'], rows: 3 }],
      },
      {
        heading: 'Recommendations for the Board or lodge',
        blocks: [{ kind: 'table', caption: 'Recommendations', columns: ['Recommendation', 'To be presented to', 'By'], rows: 3 }],
      },
      {
        heading: 'Action items',
        blocks: [{ kind: 'table', caption: 'Action items', columns: ['Action', 'Owner', 'Due'], rows: 5 }],
      },
      {
        heading: 'Next meeting',
        blocks: [{ kind: 'fields', fields: [{ label: 'Date, time and place' }] }],
      },
    ],
  },
  {
    slug: 'annual-operating-plan',
    title: 'Annual operating plan',
    purpose: 'Plan the year’s objectives, activities, resources and anticipated expenses for approval.',
    useWhen: 'For a committee’s initial operating plan, even one covering part of a year, then at the start of each year and whenever the plan changes enough to need approval again.',
    records: false,
    guidance: [
      { label: 'Committee Startup Guide: initial operating plan', href: `${toolkitHrefs.guide}#7-write-an-initial-operating-plan` },
      { label: 'Committee Startup Guide: objectives', href: `${toolkitHrefs.guide}#5-set-objectives-and-priorities` },
      { label: 'What can a committee decide?', href: toolkitHrefs.authority },
    ],
    sections: [
      {
        ...header,
        blocks: [
          ...header.blocks,
          { kind: 'fields', fields: [{ label: 'Plan year', hint: 'The Moose fiscal year runs from May 1 to April 30.' }] },
        ],
      },
      {
        heading: 'Objectives',
        blocks: [{ kind: 'table', caption: 'Objectives', columns: ['Objective', 'Measure', 'Target date'], rows: 4 }],
      },
      {
        heading: 'Activities',
        blocks: [{ kind: 'table', caption: 'Activities', columns: ['Activity', 'Month', 'Lead', 'Volunteers needed', 'Approval needed'], rows: 6 }],
      },
      {
        heading: 'Resources',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Volunteers and skills', lines: 2 },
              { label: 'Facilities and equipment', lines: 2 },
              { label: 'Supplies', lines: 2 },
              { label: 'Partner organizations', lines: 2 },
            ],
          },
        ],
      },
      {
        heading: 'Anticipated expenses and income',
        blocks: [
          { kind: 'table', caption: 'Budget', columns: ['Item', 'Estimated cost', 'Estimated income', 'Notes'], rows: 6 },
          {
            kind: 'note',
            text: 'Committee money is handled by the lodge Administrator and deposited in the lodge’s general fund (General Laws §43.3). Contracts, leases and the other transactions listed in §43.4 need membership approval, and some also need a special meeting, a Chief Compliance Officer dispensation or both, with the exceptions in §43.3 and §43.4. An approved budget does not replace those approvals.',
          },
        ],
      },
      {
        heading: 'Approvals',
        blocks: [
          {
            kind: 'table',
            caption: 'Approvals',
            columns: ['What needs approval', 'Who approves', 'Meeting type or dispensation', 'Date requested', 'Outcome'],
            rows: 4,
          },
        ],
      },
    ],
  },
  {
    slug: 'project-proposal',
    title: 'Project proposal',
    purpose: 'Describe a proposed activity and the approvals it needs.',
    useWhen: 'Before starting an activity that is not already part of an approved plan.',
    records: false,
    guidance: [
      { label: 'Committee Startup Guide: approvals', href: `${toolkitHrefs.guide}#8-get-the-approvals-you-need` },
      { label: 'What can a committee decide?', href: toolkitHrefs.authority },
      { label: 'Written New Business guide', href: '/meetings/written-new-business/' },
    ],
    sections: [
      header,
      {
        heading: 'The proposal',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Project name' },
              { label: 'What we propose', lines: 3 },
              { label: 'Why, and who benefits', lines: 3 },
              { label: 'When and where' },
            ],
          },
        ],
      },
      {
        heading: 'People and resources',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Volunteers and skills needed', lines: 2 },
              { label: 'Facilities, equipment and supplies', lines: 2 },
              { label: 'Partner organizations', lines: 2 },
            ],
          },
        ],
      },
      {
        heading: 'Costs and income',
        blocks: [{ kind: 'table', caption: 'Costs and income', columns: ['Item', 'Estimated cost', 'Estimated income'], rows: 4 }],
      },
      {
        heading: 'Safety and risks',
        blocks: [{ kind: 'fields', fields: [{ label: 'What could go wrong, and how we will handle it', lines: 3 }] }],
      },
      {
        heading: 'Approvals needed',
        intro: 'Check every box that applies. Ask the President or Administrator if you are unsure.',
        blocks: [
          {
            kind: 'checklist',
            items: [
              'Already covered by an approved plan or grant (say which and when)',
              'Board of Officers consideration',
              'Membership approval at a regular meeting',
              'Membership approval at a special meeting',
              'Chief Compliance Officer dispensation',
              'Spending, fundraising or any other obligation for the lodge',
              'A contract, lease or purchase',
              'Use of the lodge home, equipment or name',
              'Other Moose International authorization',
              'Other',
            ],
          },
          {
            kind: 'note',
            text: 'General Laws §43.4: contracts and leases need membership approval and a Chief Compliance Officer dispensation. Purchases of personal property or equipment under $10,000 need membership approval. Purchases over $10,000, borrowing (including credit cards), withdrawing or reducing savings, encumbering assets, real estate and other balance-sheet transactions need a special meeting and a dispensation. Exceptions: refinancing an existing approved loan at a lower rate or shorter term, with no funds to the lodge, needs no dispensation (§43.4); withdrawals from an authorized committee savings account need lodge approval but no dispensation (§43.3). §43.4 does not say how a purchase of exactly $10,000 is treated. An approved plan or budget does not replace these approvals.',
          },
          {
            kind: 'fields',
            fields: [
              { label: 'Approval procedure that applies', hint: 'For example, Board consideration, then membership approval at a regular or special meeting, and any dispensation. Confirm with the President or Administrator.', lines: 2 },
            ],
          },
        ],
      },
      {
        heading: 'Requested action',
        blocks: [{ kind: 'fields', fields: [{ label: 'We ask that', hint: 'One sentence the Board or lodge can act on.', lines: 2 }] }],
      },
    ],
  },
  {
    slug: 'action-item-register',
    title: 'Action item register',
    purpose: 'Track who is doing what, by when, and how it is going.',
    useWhen: 'Throughout the year. Review it at every committee meeting.',
    records: false,
    guidance: [{ label: 'Committee Startup Guide: measuring progress', href: `${toolkitHrefs.guide}#10-measure-progress` }],
    sections: [
      {
        heading: 'Committee',
        blocks: [{ kind: 'fields', fields: [{ label: 'Committee' }, { label: 'Period' }] }],
      },
      {
        heading: 'Action items',
        blocks: [
          { kind: 'table', caption: 'Action items', columns: ['No.', 'Action', 'Owner', 'Opened', 'Due', 'Status'], rows: 12 },
          { kind: 'note', text: 'Status: Not started, In progress, Waiting on approval, Done, or Dropped. Record why an item was dropped.' },
        ],
      },
    ],
  },
  {
    slug: 'monthly-committee-report',
    title: 'Monthly committee report',
    purpose: 'Report accomplishments, activities and outstanding needs to the Board of Officers or the lodge.',
    useWhen: 'Each month, or whenever the President asks for a report.',
    records: true,
    guidance: [
      { label: 'Committee Startup Guide: meeting and reporting schedule', href: `${toolkitHrefs.guide}#9-set-the-meeting-and-reporting-schedule` },
      { label: 'What does a committee chair do?', href: '/learn/committee-leadership/' },
      { label: 'How to log your volunteer hours', href: '/learn/volunteer-hours/' },
    ],
    sections: [
      {
        heading: 'Report details',
        blocks: [
          {
            kind: 'fields',
            fields: [{ label: 'Committee' }, { label: 'Month' }, { label: 'Reported to', hint: 'Board of Officers, lodge meeting, or both.' }, { label: 'Presented by' }],
          },
        ],
      },
      {
        heading: 'Purpose',
        blocks: [{ kind: 'fields', fields: [{ label: 'What the committee is working toward', lines: 2 }] }],
      },
      {
        heading: 'Accomplishments',
        blocks: [{ kind: 'fields', fields: [{ label: 'Work completed since the last report', lines: 3 }] }],
      },
      {
        heading: 'Activities',
        blocks: [{ kind: 'table', caption: 'Activities', columns: ['Activity', 'Date', 'Result or status'], rows: 4 }],
      },
      {
        heading: 'Volunteer participation',
        blocks: [
          { kind: 'fields', fields: [{ label: 'Number of volunteers' }, { label: 'Approximate hours' }] },
          { kind: 'note', text: 'Each volunteer logs their own hours with Moose International. This report does not submit hours for anyone.' },
        ],
      },
      {
        heading: 'Expenses and income',
        blocks: [{ kind: 'fields', fields: [{ label: 'As recorded by the Administrator', lines: 2 }] }],
      },
      {
        heading: 'Outstanding needs',
        blocks: [{ kind: 'fields', fields: [{ label: 'Volunteers, supplies or help we need', lines: 2 }] }],
      },
      {
        heading: 'Decisions requested',
        blocks: [{ kind: 'fields', fields: [{ label: 'What we ask the Board or lodge to decide', lines: 2 }] }],
      },
      {
        heading: 'Next steps',
        blocks: [{ kind: 'fields', fields: [{ label: 'Before the next report', lines: 2 }] }],
      },
    ],
  },
  {
    slug: 'written-new-business',
    title: 'Written New Business',
    purpose: 'Put a proposal that needs formal lodge consideration in writing for referral to the Board of Officers.',
    useWhen: 'When a proposal is new business for the lodge. General Laws §42.8 requires it in writing, referred first to the Board of Officers, which reports at the next regular meeting.',
    records: false,
    guidance: [
      { label: 'Written New Business guide', href: '/meetings/written-new-business/' },
      { label: 'Committee Startup Guide: approvals', href: `${toolkitHrefs.guide}#8-get-the-approvals-you-need` },
    ],
    sections: [
      {
        heading: 'Submission',
        blocks: [
          {
            kind: 'note',
            text: 'Completing or downloading this template does not submit anything to the lodge. It is a way to put your proposal in writing.',
          },
          {
            kind: 'fields',
            fields: [
              { label: 'To', hint: 'The Board of Officers, which considers new business and reports at the next regular meeting (General Laws §42.8).' },
              { label: 'Submitted by' },
              { label: 'For the committee (if any)' },
              { label: 'Date submitted' },
            ],
          },
        ],
      },
      {
        heading: 'Request',
        blocks: [{ kind: 'fields', fields: [{ label: 'I propose that', hint: 'One clear sentence.', lines: 2 }] }],
      },
      {
        heading: 'Background',
        blocks: [{ kind: 'fields', fields: [{ label: 'Why this matters, and what has been done so far', lines: 3 }] }],
      },
      {
        heading: 'Cost and resources',
        blocks: [{ kind: 'fields', fields: [{ label: 'Expected cost, income, volunteers and lodge resources', lines: 3 }] }],
      },
      {
        heading: 'Who will carry it out',
        blocks: [{ kind: 'fields', fields: [{ label: 'Committee or members responsible', lines: 2 }] }],
      },
      {
        heading: 'Follow-up',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Delivered to', hint: 'Record the person or place you gave it to, and how.' },
              { label: 'Receipt confirmed on' },
              { label: 'Board report given on', hint: 'The next regular lodge meeting after the Board considers it.' },
              { label: 'Outcome' },
            ],
          },
          {
            kind: 'note',
            text: 'Keep a dated copy. Presenting it starts the referral to the Board; it does not lead straight to debate or a vote. The Board must report on the item, but that does not guarantee approval or a vote on a particular date.',
          },
        ],
      },
    ],
  },
  {
    slug: 'leadership-handoff',
    title: 'Leadership handoff',
    purpose: 'Pass on responsibilities, outstanding projects and where relevant records are kept.',
    useWhen: 'When a chair steps down or a new administration begins.',
    records: true,
    guidance: [
      { label: 'Committee Startup Guide: measuring progress', href: `${toolkitHrefs.guide}#10-measure-progress` },
      { label: 'What does a committee chair do?', href: '/learn/committee-leadership/' },
    ],
    sections: [
      {
        heading: 'Handoff details',
        blocks: [{ kind: 'fields', fields: [{ label: 'Committee' }, { label: 'Outgoing chair' }, { label: 'Incoming chair' }, { label: 'Date' }] }],
      },
      {
        heading: 'Responsibilities and authority',
        blocks: [
          {
            kind: 'fields',
            fields: [
              { label: 'Current charter or purpose', hint: 'Attach the committee charter if there is one.', lines: 2 },
              { label: 'Approvals still in effect, with who approved them and when', lines: 3 },
            ],
          },
        ],
      },
      {
        heading: 'Outstanding projects',
        blocks: [{ kind: 'table', caption: 'Outstanding projects', columns: ['Project', 'Status', 'Next step', 'Due'], rows: 4 }],
      },
      {
        heading: 'Open action items',
        blocks: [{ kind: 'fields', fields: [{ label: 'See the action item register, or list them here', lines: 3 }] }],
      },
      {
        heading: 'Upcoming dates',
        blocks: [{ kind: 'table', caption: 'Upcoming dates', columns: ['Date', 'What'], rows: 4 }],
      },
      {
        heading: 'Records',
        blocks: [
          { kind: 'table', caption: 'Records', columns: ['Record', 'Where the lodge keeps it'], rows: 4 },
          { kind: 'note', text: 'Say where records are kept. Do not copy confidential records into this handoff.' },
        ],
      },
      {
        heading: 'Partners',
        blocks: [
          { kind: 'fields', fields: [{ label: 'Organizations the committee works with', lines: 2 }] },
          { kind: 'note', text: 'Share personal contact details only with the person’s permission.' },
        ],
      },
      {
        heading: 'Lessons learned',
        blocks: [{ kind: 'fields', fields: [{ label: 'What worked, and what to change', lines: 3 }] }],
      },
    ],
  },
];

export function getTemplate(slug: string): CommitteeTemplate | undefined {
  return committeeTemplates.find((template) => template.slug === slug);
}

export function templateHref(slug: string): string {
  return `${toolkitHrefs.templates}${slug}/`;
}

/** Saved-item id. Prefixed so it can never collide with an article slug. */
export function templateSaveId(slug: string): string {
  return `committee-template-${slug}`;
}

export type TemplateFormat = 'rtf' | 'txt';

export function templateFileHref(slug: string, format: TemplateFormat): string {
  return `${toolkitHrefs.templates}files/${slug}.${format}`;
}
