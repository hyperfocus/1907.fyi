/**
 * Volunteer Skills Registry (milestone 3A): the shared taxonomy, choices, limits, consent text and
 * validation. Pages, the adapter and tests read everything from here. Firestore rules check the
 * format of skill and category ids, not the list itself, so adding a skill or category needs no rules
 * or data change.
 */

import type { FieldError } from '../ui/errors';

export const SKILLS_SCHEMA_VERSION = 1;

/** Changing what the registry collects, or who may see it, needs a new version and fresh consent. */
export const SKILLS_CONSENT_VERSION = 'skills-2026-12-22';

export interface SkillOption {
  id: string;
  label: string;
  /** Work that can be regulated (licensing, insurance or lodge approval). */
  regulated?: boolean;
}

export interface SkillCategory {
  id: string;
  label: string;
  skills: SkillOption[];
}

export const skillCategories: SkillCategory[] = [
  {
    id: 'kitchen',
    label: 'Kitchen and food service',
    skills: [
      { id: 'cooking', label: 'Cooking' },
      { id: 'food-prep', label: 'Food preparation' },
      { id: 'baking', label: 'Baking' },
      { id: 'dishwashing', label: 'Dishwashing' },
      { id: 'kitchen-cleanup', label: 'Kitchen cleanup' },
      { id: 'food-service', label: 'Food service' },
    ],
  },
  {
    id: 'building',
    label: 'Building and maintenance',
    skills: [
      { id: 'carpentry', label: 'Carpentry' },
      { id: 'plumbing', label: 'Plumbing', regulated: true },
      { id: 'electrical', label: 'Electrical', regulated: true },
      { id: 'hvac', label: 'HVAC', regulated: true },
      { id: 'painting', label: 'Painting' },
      { id: 'general-repairs', label: 'General repairs and maintenance' },
      { id: 'cleaning', label: 'Cleaning' },
      { id: 'landscaping', label: 'Landscaping' },
      { id: 'grounds', label: 'Grounds maintenance' },
    ],
  },
  {
    id: 'technology',
    label: 'Technology',
    skills: [
      { id: 'computer-support', label: 'Computer support' },
      { id: 'networking', label: 'Networking' },
      { id: 'web-development', label: 'Website development' },
      { id: 'software-development', label: 'Software development' },
      { id: 'audio-video', label: 'Audio and video' },
      { id: 'photography', label: 'Photography' },
    ],
  },
  {
    id: 'events',
    label: 'Events and activities',
    skills: [
      { id: 'event-planning', label: 'Event planning' },
      { id: 'event-setup', label: 'Event setup' },
      { id: 'event-cleanup', label: 'Event cleanup' },
      { id: 'fundraising', label: 'Fundraising' },
      { id: 'entertainment', label: 'Entertainment' },
      { id: 'decorating', label: 'Decorating' },
    ],
  },
  {
    id: 'administrative',
    label: 'Administrative and professional',
    skills: [
      { id: 'bookkeeping', label: 'Accounting and bookkeeping' },
      { id: 'admin-assistance', label: 'Administrative assistance' },
      { id: 'communications', label: 'Communications' },
      { id: 'graphic-design', label: 'Graphic design' },
      { id: 'marketing', label: 'Marketing' },
      { id: 'project-coordination', label: 'Project coordination' },
    ],
  },
  {
    id: 'community',
    label: 'Community service',
    skills: [
      { id: 'donation-collection', label: 'Donation collection' },
      { id: 'sorting-distribution', label: 'Sorting and distribution' },
      { id: 'community-outreach', label: 'Community outreach' },
      { id: 'transportation', label: 'Transportation', regulated: true },
      { id: 'general-assistance', label: 'General volunteer assistance' },
    ],
  },
];

const skillIndex = new Map(skillCategories.flatMap((category) => category.skills.map((skill) => [skill.id, { ...skill, category }])));
const categoryIndex = new Map(skillCategories.map((category) => [category.id, category]));

export function skillById(id: string): (SkillOption & { category: SkillCategory }) | null {
  return skillIndex.get(id) ?? null;
}

export function categoryById(id: string): SkillCategory | null {
  return categoryIndex.get(id) ?? null;
}

/** Ids are lowercase words joined by hyphens; Firestore rules check the same format. */
export const TAXONOMY_ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;

export const skillLevels = ['unstated', 'learning', 'some', 'experienced', 'professional'] as const;
export type SkillLevel = (typeof skillLevels)[number];
export const skillLevelLabels: Record<SkillLevel, string> = {
  unstated: 'Experience not stated',
  learning: 'Willing to learn',
  some: 'Some experience',
  experienced: 'Experienced',
  professional: 'Professional experience',
};

export const serviceScopes = ['lodge', 'community', 'both'] as const;
export type SkillsServiceScope = (typeof serviceScopes)[number];
export const serviceScopeLabels: Record<SkillsServiceScope, string> = {
  lodge: 'Lodge operations',
  community: 'Community service outside the lodge',
  both: 'Both',
};

export const commitmentOptions = ['one-time', 'recurring', 'occasional', 'urgent'] as const;
export type CommitmentOption = (typeof commitmentOptions)[number];
export const commitmentLabels: Record<CommitmentOption, string> = {
  'one-time': 'One-time projects',
  recurring: 'Recurring activities',
  occasional: 'Occasional help',
  urgent: 'Urgent requests',
};

export const availabilityOptions = [
  'weekday-mornings',
  'weekday-afternoons',
  'weekday-evenings',
  'weekend-mornings',
  'weekend-afternoons',
  'weekend-evenings',
  'flexible',
  'discuss',
] as const;
export type AvailabilityOption = (typeof availabilityOptions)[number];
export const availabilityLabels: Record<AvailabilityOption, string> = {
  'weekday-mornings': 'Weekday mornings',
  'weekday-afternoons': 'Weekday afternoons',
  'weekday-evenings': 'Weekday evenings',
  'weekend-mornings': 'Weekend mornings',
  'weekend-afternoons': 'Weekend afternoons',
  'weekend-evenings': 'Weekend evenings',
  flexible: 'Flexible',
  discuss: 'Contact me to discuss',
};

export const contactChannels = ['website', 'email', 'phone'] as const;
export type ContactChannel = (typeof contactChannels)[number];
export const contactChannelLabels: Record<ContactChannel, string> = {
  website: 'On this website',
  email: 'By email',
  phone: 'By phone',
};

export const participationStatuses = ['active', 'paused'] as const;
export type ParticipationStatus = (typeof participationStatuses)[number];
export const participationLabels: Record<ParticipationStatus | 'none', string> = {
  none: 'Not participating',
  active: 'Active',
  paused: 'Paused',
};

export const SKILLS_LIMITS = {
  skills: 50,
  activities: 12,
  otherSkills: 300,
  experience: 1000,
  qualifications: 500,
  availabilityNote: 200,
  phone: 25,
} as const;

/**
 * A limited safeguard, matched by the Firestore rules: six or more digits in a row usually mean a
 * license, certificate or identification number. It cannot recognize every such number (letters,
 * spaces or dashes defeat it), so the form and the privacy notice ask members not to enter them.
 * Shorter numbers and grouped ones such as “100,000” or “2019-2023” stay allowed.
 */
const ID_NUMBER_PATTERN = /[0-9]{6,}/;
/** Digits with common phone punctuation; at least seven digits. Matches the rules' pattern. */
export const PHONE_PATTERN = /^[0-9+(). -]{7,25}$/;

export interface SkillsContactChoices {
  website: boolean;
  email: boolean;
  phone: boolean;
  phoneNumber: string | null;
  preferredChannel: ContactChannel | null;
}

/** What a member enters. Status and consent are handled by the save, not the form fields. */
export interface VolunteerSkillsInput {
  skills: Record<string, SkillLevel>;
  otherSkills: string | null;
  experience: string | null;
  qualifications: string | null;
  activities: string[];
  serviceScope: SkillsServiceScope | null;
  commitments: CommitmentOption[];
  availability: AvailabilityOption[];
  availabilityNote: string | null;
  contact: SkillsContactChoices;
}

export function emptySkillsInput(): VolunteerSkillsInput {
  return {
    skills: {},
    otherSkills: null,
    experience: null,
    qualifications: null,
    activities: [],
    serviceScope: null,
    commitments: [],
    availability: [],
    availabilityNote: null,
    contact: { website: false, email: false, phone: false, phoneNumber: null, preferredChannel: null },
  };
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function digitCount(value: string): number {
  return value.replace(/[^0-9]/g, '').length;
}

const ID_NUMBER_MESSAGE =
  'This looks like it may include a license, certificate or ID number. Please describe it in words without the number.';

/** Shown on the form and in the privacy notice. */
export const sensitiveNumbersNotice =
  'Do not enter license, certificate, Social Security, driver’s license or other identification numbers, and do not upload documents. Describe a qualification in words instead. The form catches some long numbers, but it cannot recognize every one, so please check what you write.';

/**
 * Normalizes and checks a member's entries. Returns the cleaned input, or field errors in plain
 * language. Ids outside the current taxonomy are dropped, so a retired skill disappears on save.
 */
export function validateVolunteerSkills(
  raw: VolunteerSkillsInput,
  options: { hasEmail: boolean },
): { ok: true; value: VolunteerSkillsInput } | { ok: false; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const skills: Record<string, SkillLevel> = {};
  for (const [id, level] of Object.entries(raw.skills)) {
    if (!skillById(id)) continue;
    skills[id] = (skillLevels as readonly string[]).includes(level) ? level : 'unstated';
  }
  const value: VolunteerSkillsInput = {
    skills,
    otherSkills: cleanText(raw.otherSkills),
    experience: cleanText(raw.experience),
    qualifications: cleanText(raw.qualifications),
    activities: [...new Set(raw.activities.filter((id) => categoryById(id)))],
    serviceScope: raw.serviceScope && (serviceScopes as readonly string[]).includes(raw.serviceScope) ? raw.serviceScope : null,
    commitments: commitmentOptions.filter((option) => raw.commitments.includes(option)),
    availability: availabilityOptions.filter((option) => raw.availability.includes(option)),
    availabilityNote: cleanText(raw.availabilityNote),
    contact: {
      website: raw.contact.website === true,
      email: raw.contact.email === true,
      phone: raw.contact.phone === true,
      phoneNumber: raw.contact.phone === true ? cleanText(raw.contact.phoneNumber) : null,
      preferredChannel: raw.contact.preferredChannel,
    },
  };

  if (Object.keys(value.skills).length === 0 && !value.otherSkills) {
    errors.push({ field: 'skillChoices', message: 'Choose at least one skill, or describe one under Other skills.' });
  }
  const texts: Array<[string, string | null, number]> = [
    ['skillOther', value.otherSkills, SKILLS_LIMITS.otherSkills],
    ['skillExperience', value.experience, SKILLS_LIMITS.experience],
    ['skillQualifications', value.qualifications, SKILLS_LIMITS.qualifications],
    ['skillAvailabilityNote', value.availabilityNote, SKILLS_LIMITS.availabilityNote],
  ];
  for (const [field, text, max] of texts) {
    if (!text) continue;
    if (text.length > max) errors.push({ field, message: `Use at most ${max} characters.` });
    else if (ID_NUMBER_PATTERN.test(text)) errors.push({ field, message: ID_NUMBER_MESSAGE });
  }

  const contact = value.contact;
  if (contact.email && !options.hasEmail) {
    errors.push({ field: 'skillEmail', message: 'Your website account has no email address to use.' });
  }
  if (contact.phone) {
    const phone = contact.phoneNumber;
    if (!phone) errors.push({ field: 'skillPhone', message: 'Enter a phone number, or uncheck “By phone”.' });
    else if (!PHONE_PATTERN.test(phone) || digitCount(phone) < 7) {
      errors.push({ field: 'skillPhone', message: 'Enter a phone number using digits, spaces, dashes or parentheses.' });
    }
  }
  if (contact.preferredChannel && !contact[contact.preferredChannel]) {
    errors.push({ field: 'skillPreferredChannel', message: 'Choose a preferred way you have also allowed, or clear the preference.' });
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/** Field name to control id, for the shared form validation summary. */
export const skillsFieldMap: Record<string, string> = {
  skillChoices: 'skills-choices',
  skillOther: 'skills-other',
  skillExperience: 'skills-experience',
  skillQualifications: 'skills-qualifications',
  skillAvailabilityNote: 'skills-availability-note',
  skillEmail: 'skills-contact-email',
  skillPhone: 'skills-phone',
  skillPreferredChannel: 'skills-preferred',
  skillConsent: 'skills-consent',
};

/** Shown before a member joins, and on the privacy policy. */
export const skillsPrivacyPoints: Array<{ heading: string; text: string }> = [
  {
    heading: 'What is collected',
    text: 'The skills you choose, how much experience you have, anything you write about your experience, qualifications or availability, the kinds of help you would like to give, and how you are comfortable being contacted. Email contact uses the address you sign in with. A phone number is saved only if you choose phone contact. Please do not enter license, certificate or identification numbers; the form catches some, not all.',
  },
  {
    heading: 'Why',
    text: 'So the lodge can, in a future update, find members who offered the kind of help a project needs. Nothing is matched or sent automatically.',
  },
  {
    heading: 'Who can see it',
    text: 'Only you, while signed in. Organizers, committee coordinators, administrators and other members cannot see it through this website, and it is never shown publicly. If a future update lets authorized organizers search active profiles, this notice will change and you will be asked to agree again first.',
  },
  {
    heading: 'How it is used',
    text: 'Taking part does not sign you up for anything, assign you to a committee, or turn on email, push or other notices. Qualifications are your own description; this website and the lodge do not verify them.',
  },
  {
    heading: 'Pausing and withdrawing',
    text: 'You can edit, pause or resume at any time. Withdrawing deletes your skills profile and contact choices. Your volunteer sign-ups and committee requests are not affected.',
  },
];

export const skillsConsentLabel =
  'I have read this, and I want to share my skills profile on these terms. I can pause or withdraw at any time.';

export const regulatedWorkNotice =
  'Some work, such as electrical, plumbing, HVAC or driving others, may need a license, insurance, supervision or lodge approval. A skills profile does not authorize anyone to do regulated work.';
