import { ZodError } from 'astro/zod';

type IssueLike = {
  code?: string;
  message?: string;
  path?: PropertyKey[];
  minimum?: number | bigint;
  maximum?: number | bigint;
  format?: string;
  origin?: string;
};

const fieldLabels: Record<string, string> = {
  title: 'Title',
  description: 'Description',
  category: 'Category',
  origin: 'Origin',
  startDate: 'Start date',
  endDate: 'End date',
  timeKnown: 'Time known',
  startTime: 'Start time',
  endTime: 'End time',
  location: 'Location',
  timezone: 'Timezone',
  repeats: 'Repeats',
  repeatUntil: 'Repeat until',
  weekday: 'Weekday',
  ordinalWeek: 'Ordinal week',
  exceptionDates: 'Exception dates',
  status: 'Status',
  cancellationNotice: 'Cancellation notice',
  sourceUrl: 'Source URL',
  sourceType: 'Source type',
  verificationStatus: 'Verification',
  verifiedDate: 'Verified date',
  kind: 'Kind of help',
  skills: 'Experience, qualifications or training',
  volunteersRequested: 'Total volunteers needed',
  roles: 'Roles',
  groupId: 'Sponsoring committee or group',
  serviceScope: 'Kind of service',
  details: 'What volunteers should know',
  contactVisibility: 'Contact visibility',
  contactLabel: 'Public contact label',
  relatedCalendarEventId: 'Related calendar event',
  summary: 'Summary',
  body: 'Body',
  pinned: 'Pinned',
  publishAt: 'Publish at',
  expiresAt: 'Expires at',
  role: 'Proposed website role',
  reason: 'Administrative reason',
  skillChoices: 'Skills',
  skillOther: 'Other skills',
  skillExperience: 'Experience',
  skillQualifications: 'Qualifications or training',
  skillAvailabilityNote: 'Availability note',
  skillEmail: 'Email contact',
  skillPhone: 'Phone number',
  skillPreferredChannel: 'Preferred way to be contacted',
  skillConsent: 'Agreement',
  skillShareWebsite: 'Organizer search',
  skillShareConsent: 'Organizer search agreement',
  invitationMessage: 'Short note',
};

const knownMessages: Record<string, string> = {
  'Must be a real calendar date': 'Enter a real calendar date.',
  'Source URL must be http or https': 'Source URL must start with http:// or https://.',
  'startTime is required when timeKnown is true': 'Enter a start time, or uncheck “Time known”.',
  'endTime must be after startTime on the same day': 'End time must be after the start time.',
  'Do not invent times when timeKnown is false': 'Clear the times, or check “Time known”.',
  'endDate cannot be before startDate': 'End date cannot be before the start date.',
  'repeatUntil is required for recurring events': 'Choose a repeat-until date for recurring events.',
  'repeatUntil cannot be before startDate': 'Repeat until cannot be before the start date.',
  'Recurring events use a single-day span; set endDate equal to startDate or omit it':
    'For recurring events, leave end date empty or match the start date.',
  'weekday is required for monthly-weekday': 'Choose a weekday for this monthly pattern.',
  'ordinalWeek is required for monthly-weekday': 'Choose which week of the month (first, second, …).',
  'Member-reported listings cannot use the official category':
    'Member-reported listings cannot use the official category.',
  'Member-reported information cannot be marked verified':
    'Member-reported information cannot be marked verified.',
  'Member-reported events cannot claim lodge or Moose International source types':
    'Member-reported events cannot use lodge or Moose International source types.',
  'Official events need an http(s) source URL': 'Official events need an http(s) source URL.',
  'Official events must be verified before publish/cancel':
    'Verify official events before publishing or cancelling.',
  'verifiedDate required for official publish/cancel':
    'Enter the verified date before publishing or cancelling an official event.',
  'verifiedDate required when verified': 'Enter the verified date when verification is Verified.',
  'Verified lodge-official events need a source URL': 'Verified lodge-official events need a source URL.',
  'cancellationNotice required when cancelled': 'Enter a cancellation notice (at least a short sentence).',
  'Announcements must be verified before publishing': 'Set verification to Verified before publishing.',
  'verifiedDate required to publish': 'Enter the verified date before publishing.',
  'Official lodge announcements need an https source URL before publication':
    'Official lodge announcements need an https:// source URL before publishing.',
  'expiresAt must be after publishAt': 'The expiration must be after the publish time.',
  'Use plain text or Markdown; HTML, scripts, and script links are not allowed':
    'Use plain text or Markdown. HTML, scripts, and script links are not allowed.',
};

export interface FieldError {
  field: string;
  message: string;
}

export function labelForField(field: string): string {
  return fieldLabels[field] ?? field;
}

export function humanizeIssue(issue: IssueLike): string {
  const raw = issue.message?.trim() || 'This field is invalid.';
  if (knownMessages[raw]) return knownMessages[raw];

  const tooSmall = /Too small: expected string to have >=(\d+)/i.exec(raw);
  if (tooSmall) return `Enter at least ${Number(tooSmall[1])} characters.`;
  const tooBig = /Too big: expected string to have <=(\d+)/i.exec(raw);
  if (tooBig) return `Use at most ${Number(tooBig[1])} characters.`;

  if (issue.code === 'too_small' && issue.minimum != null) {
    const minimum = Number(issue.minimum);
    if (minimum === 1) return 'This field is required.';
    return `Enter at least ${minimum} characters.`;
  }
  if (issue.code === 'too_big' && issue.maximum != null) {
    return `Use at most ${Number(issue.maximum)} characters.`;
  }
  if (issue.code === 'invalid_type') {
    return 'This field is required.';
  }
  if (issue.code === 'invalid_format' || issue.code === 'invalid_string') {
    if (/url/i.test(raw) || issue.format === 'url') return 'Enter a valid http(s) URL.';
    return 'Enter a valid value.';
  }
  if (/^Required$/i.test(raw)) return 'This field is required.';
  if (/expected string/i.test(raw)) return 'This field is required.';
  return raw.endsWith('.') ? raw : `${raw}.`;
}

export function fieldErrorsFromZod(error: ZodError): FieldError[] {
  const seen = new Set<string>();
  const out: FieldError[] = [];
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? '_form');
    if (seen.has(field)) continue;
    seen.add(field);
    out.push({ field, message: humanizeIssue(issue as IssueLike) });
  }
  return out;
}

export function humanizeError(error: unknown): string {
  if (error instanceof ZodError) {
    const fields = fieldErrorsFromZod(error);
    if (fields.length === 1) return fields[0]!.message;
    if (fields.length > 1) return `Please fix ${fields.length} items in the form.`;
    return 'Please check the form and try again.';
  }
  if (error instanceof Error && error.message.trim()) {
    const message = error.message.trim();
    if (message.startsWith('[') || message.includes('ZodError') || message.includes('"code":')) {
      return 'Something went wrong while saving. Please review the form and try again.';
    }
    return message.endsWith('.') ? message : `${message}.`;
  }
  return 'Something went wrong. Please try again.';
}
