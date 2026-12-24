import { z } from 'astro/zod';
import { LEADER_LIMITS, containsContactDetails, leaderSlots } from './leadership/model';
import { citationProblem, citationSourceIds } from './organization/sources';
import {
  committeeInterests,
  organizationGroups,
  relationshipTypes,
  standingCommitteeIds,
  statementBases,
  trusteeModels,
} from './organization/types';

export const authorityLevels = [
  'moose-international',
  'parliamentary',
  'new-jersey-law',
  'recommended-practice',
  'lodge-bylaws',
  'site-editorial',
] as const;

export const articleSections = ['learning', 'meetings', 'get-involved', 'about'] as const;
export const announcementCategories = ['announcement', 'education', 'community'] as const;
export const announcementOrigins = ['independent', 'lodge-official'] as const;
export const eventCategories = ['official', 'social', 'volunteer', 'committee'] as const;
export const repeatIntervals = ['none', 'weekly', 'monthly'] as const;
export const volunteerKinds = [
  'preparation',
  'cleanup',
  'maintenance',
  'community-service',
  'fundraising',
  'special-project',
  'general',
] as const;
export const volunteerStatuses = ['open', 'filled', 'completed', 'cancelled'] as const;
export const contactVisibilities = ['none', 'public', 'organizers-only'] as const;
export const resourceCategories = [
  'general-laws',
  'social-quarters',
  'bylaws',
  'forms',
  'handbooks',
  'training',
  'new-jersey',
  'parliamentary',
] as const;

export type AuthorityLevel = (typeof authorityLevels)[number];
export type ArticleSection = (typeof articleSections)[number];
export type AnnouncementCategory = (typeof announcementCategories)[number];
export type AnnouncementOrigin = (typeof announcementOrigins)[number];
export type EventCategory = (typeof eventCategories)[number];
export type RepeatInterval = (typeof repeatIntervals)[number];
export type VolunteerKind = (typeof volunteerKinds)[number];
export type VolunteerStatus = (typeof volunteerStatuses)[number];
export type ContactVisibility = (typeof contactVisibilities)[number];
export type ResourceCategory = (typeof resourceCategories)[number];

const calendarDate = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.date()]).transform((value) => {
  if (typeof value === 'string') return value;
  const year = value.getUTCFullYear();
  const month = String(value.getUTCMonth() + 1).padStart(2, '0');
  const day = String(value.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
});

const clockTime = z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM');

export const sourceSchema = z.object({
  title: z.string().min(1),
  url: z.url().optional(),
  publisher: z.string().optional(),
  note: z.string().optional(),
});

const sharedShape = {
  title: z.string().min(3),
  description: z.string().min(20).max(300),
  category: z.string().min(2),
  tags: z.array(z.string().min(1)).default([]),
  pubDate: calendarDate,
  updatedDate: calendarDate,
  verifiedDate: calendarDate.optional(),
  author: z.string().min(2).default('1907.fyi Editors'),
  draft: z.boolean().default(true),
  sources: z.array(sourceSchema).default([]),
  related: z.array(z.string().min(1)).default([]),
};

function datesInOrder(
  data: { draft: boolean; pubDate: string; updatedDate: string; verifiedDate?: string },
  ctx: { addIssue: (issue: { code: 'custom'; message: string; path: string[] }) => void },
) {
  if (data.updatedDate < data.pubDate) {
    ctx.addIssue({
      code: 'custom',
      message: 'updatedDate cannot be earlier than pubDate.',
      path: ['updatedDate'],
    });
  }
  if (!data.draft && !data.verifiedDate) {
    ctx.addIssue({
      code: 'custom',
      message: 'Published entries require verifiedDate.',
      path: ['verifiedDate'],
    });
  }
  if (data.verifiedDate && data.verifiedDate < data.pubDate) {
    ctx.addIssue({
      code: 'custom',
      message: 'verifiedDate cannot be earlier than pubDate.',
      path: ['verifiedDate'],
    });
  }
}

export const citationSchema = z
  .object({
    source: z.enum(citationSourceIds),
    section: z.string().regex(/^\d+\.\d+$/).optional(),
    pages: z.string(),
  })
  .strict()
  .superRefine((citation, ctx) => {
    const problem = citationProblem(citation);
    if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['pages'] });
  });

const basisSource: Partial<Record<(typeof statementBases)[number], (typeof citationSourceIds)[number]>> = {
  'general-laws': 'general-laws-2025',
  handbook: 'handbook-2023',
};

export const statementSchema = z
  .object({
    text: z.string().min(12).max(420),
    basis: z.enum(statementBases),
    cite: z.array(citationSchema).default([]),
  })
  .strict()
  .superRefine((statement, ctx) => {
    if (statement.basis === 'general-laws' && !statement.cite.some((c) => c.source === 'general-laws-2025')) {
      ctx.addIssue({ code: 'custom', message: 'A General Laws statement must cite a General Laws section.', path: ['cite'] });
    }
    if (statement.basis === 'handbook' && !statement.cite.some((c) => c.source === 'handbook-2023')) {
      ctx.addIssue({ code: 'custom', message: 'A handbook statement must cite handbook pages.', path: ['cite'] });
    }
    const expected = basisSource[statement.basis];
    if (expected && statement.cite.some((c) => c.source !== expected)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Cite only the source that matches the label. Split a General Laws rule and handbook guidance into separate statements.',
        path: ['cite'],
      });
    }
  });

const trusteeVariantSchema = z
  .object({
    model: z.enum(trusteeModels),
    text: z.string().min(12).max(420),
    cite: z.array(citationSchema).min(1),
  })
  .strict();

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** One standing committee profile: src/content/committees/<committee-id>.md */
export const committeeSchema = z
  .object({
    name: z.string().min(3),
    order: z.number().int().min(1).max(11),
    summary: z.string().min(40).max(200),
    interests: z.array(z.enum(committeeInterests)).min(1),
    keywords: z.array(z.string().min(3)).min(2),
    specialRules: z.boolean().default(false),
    chairSelection: statementSchema,
    composition: z
      .object({
        summary: statementSchema,
        variants: z.array(trusteeVariantSchema).default([]),
      })
      .strict(),
    qualifications: z
      .object({
        chair: z.array(statementSchema).min(1),
        members: z.array(statementSchema).min(1),
      })
      .strict(),
    responsibilities: z.array(statementSchema).min(2),
    activities: z.array(statementSchema).min(2),
    participation: z.array(z.string().min(12).max(300)).min(2),
    requirements: z.array(statementSchema).min(1),
    reporting: z.array(statementSchema).min(1),
    differences: z
      .array(z.object({ text: z.string().min(20).max(500), cite: z.array(citationSchema).min(2) }).strict())
      .default([]),
    safeguards: z.array(z.string().min(12).max(300)).default([]),
    /** Editorial first steps for a new chair, shown in the Committee Startup Guide. */
    startup: z.array(z.string().min(12).max(300)).max(3).default([]),
    relatedArticles: z.array(slug).default([]),
    relatedCommittees: z.array(z.enum(standingCommitteeIds)).default([]),
    pubDate: calendarDate,
    updatedDate: calendarDate,
    verifiedDate: calendarDate.optional(),
    author: z.string().min(2).default('1907.fyi Editors'),
    draft: z.boolean().default(true),
  })
  .strict()
  .superRefine((data, ctx) => {
    datesInOrder(data, ctx);
    data.requirements.forEach((statement, index) => {
      if (statement.basis !== 'general-laws') {
        ctx.addIssue({
          code: 'custom',
          message: 'Governing requirements must come from the General Laws. Use responsibilities for handbook guidance.',
          path: ['requirements', String(index), 'basis'],
        });
      }
    });
  });

/** Board bodies, offices, and special committees: src/content/organization/roles.yaml */
export const organizationRoleSchema = z
  .object({
    id: slug,
    name: z.string().min(3),
    group: z.enum(organizationGroups),
    summary: z.string().min(20).max(300),
    selection: statementSchema.optional(),
    term: statementSchema.optional(),
    termVariants: z.array(trusteeVariantSchema).default([]),
    duties: z.array(statementSchema).default([]),
    boardMember: z.boolean().default(false),
    optional: z.boolean().default(false),
    guideHref: z.string().startsWith('/').optional(),
  })
  .strict();

/** Roles on the leadership directory: src/content/organization/leadership.yaml. Role text only. */
export const leadershipRoleSchema = z
  .object({
    id: slug,
    title: z.string().min(3).max(60),
    section: z.enum(['board', 'operations']),
    roleId: slug.optional(),
    seats: z.array(z.enum(leaderSlots)).min(1).max(3),
    description: z.string().min(40).max(600),
    forMembers: z.string().min(10).max(300),
    citation: z.string().min(10).max(120).optional(),
    mooseUniversity: z
      .object({ label: z.string().min(3).max(80), url: z.url().startsWith('https://mooseu.mooseintl.org/') })
      .strict(),
    links: z.array(z.object({ label: z.string().min(3).max(80), href: z.string().startsWith('/') }).strict()).default([]),
  })
  .strict();

const rosterText = z
  .string()
  .min(1)
  .max(LEADER_LIMITS.bio)
  .refine((value) => !containsContactDetails(value), 'Leave out contact details and links.');

/** The reviewed static roster: src/content/organization/leadership-roster.yaml. */
export const leadershipRosterSchema = z
  .object({
    id: z.enum(leaderSlots),
    displayName: z.string().min(2).max(LEADER_LIMITS.displayName),
    service: rosterText.optional(),
    recognition: rosterText.optional(),
    professional: rosterText.optional(),
    community: rosterText.optional(),
    civic: rosterText.optional(),
  })
  .strict();

/** Authority and reporting links between roles: src/content/organization/relationships.yaml */
export const organizationRelationshipSchema = z
  .object({
    id: slug,
    from: slug,
    to: slug,
    type: z.enum(relationshipTypes),
    label: z.string().min(8).max(200),
    inverse: z.string().min(8).max(200),
    basis: z.enum(['general-laws', 'handbook']),
    cite: z.array(citationSchema).min(1),
    model: z.enum(trusteeModels).optional(),
  })
  .strict()
  .superRefine((relation, ctx) => {
    const expected = relation.basis === 'general-laws' ? 'general-laws-2025' : 'handbook-2023';
    if (relation.cite.length === 0 || relation.cite.some((c) => c.source !== expected)) {
      ctx.addIssue({ code: 'custom', message: `A ${relation.basis} relationship must cite only that source.`, path: ['cite'] });
    }
  });

/** Homepage Spotlight selection. `previous` keeps the item in the Updates history. */
const spotlightShape = {
  featured: z.union([z.boolean(), z.literal('previous')]).default(false),
  featuredOn: calendarDate.optional(),
  spotlightLabel: z.string().trim().min(3).max(80).optional(),
};

export const articleSchema = z
  .object({
    ...sharedShape,
    section: z.enum(articleSections),
    authority: z.enum(authorityLevels),
    authorityNotes: z
      .array(
        z.object({
          level: z.enum(authorityLevels),
          summary: z.string().min(8),
        }),
      )
      .default([]),
    ...spotlightShape,
    officialAction: z.enum(['volunteer-hours']).optional(),
    /** Show the "How to read this guide" key for pages whose paragraphs carry source labels. */
    sourceKey: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    datesInOrder(data, ctx);
    if (data.draft) return;
    if (data.authority !== 'site-editorial' && data.sources.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Published articles that state an external authority need at least one source.',
        path: ['sources'],
      });
    }
    if (data.authority !== 'site-editorial' && data.sources.some((source) => !source.url)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Published external-authority sources need a URL.',
        path: ['sources'],
      });
    }
  });

export const announcementSchema = z
  .object({
    ...sharedShape,
    category: z.enum(announcementCategories),
    origin: z.enum(announcementOrigins).default('independent'),
    ...spotlightShape,
  })
  .superRefine((data, ctx) => {
    datesInOrder(data, ctx);
    if (!data.draft && data.origin === 'lodge-official' && !data.sources.some((source) => source.url)) {
      ctx.addIssue({
        code: 'custom',
        message: 'An official lodge announcement needs a source URL before publication.',
        path: ['sources'],
      });
    }
  });

function scheduleInOrder(
  data: { startDate: string; endDate?: string; repeats: RepeatInterval; repeatUntil?: string },
  ctx: { addIssue: (issue: { code: 'custom'; message: string; path: string[] }) => void },
) {
  if (data.endDate && data.endDate < data.startDate) {
    ctx.addIssue({
      code: 'custom',
      message: 'endDate cannot be earlier than startDate.',
      path: ['endDate'],
    });
  }
  if (data.repeats !== 'none' && !data.repeatUntil) {
    ctx.addIssue({
      code: 'custom',
      message: 'A repeating listing needs repeatUntil so the series stays bounded.',
      path: ['repeatUntil'],
    });
  }
  if (data.repeatUntil && data.repeatUntil < data.startDate) {
    ctx.addIssue({
      code: 'custom',
      message: 'repeatUntil cannot be earlier than startDate.',
      path: ['repeatUntil'],
    });
  }
}

function requireDemonstrationLabel(
  data: { demonstration: boolean; draft: boolean; title: string; description: string },
  ctx: { addIssue: (issue: { code: 'custom'; message: string; path: string[] }) => void },
) {
  if (!data.demonstration) return;
  if (!data.draft) {
    ctx.addIssue({
      code: 'custom',
      message: 'A demonstration listing is a development fixture and must stay draft: true so production builds omit it.',
      path: ['draft'],
    });
  }
  const label = `${data.title} ${data.description}`.toLowerCase();
  if (!label.includes('demonstration')) {
    ctx.addIssue({
      code: 'custom',
      message: 'A demonstration listing must say so in the title or description.',
      path: ['demonstration'],
    });
  }
}

export const eventSchema = z
  .object({
    ...sharedShape,
    category: z.enum(eventCategories),
    startDate: calendarDate,
    startTime: clockTime.optional(),
    endDate: calendarDate.optional(),
    endTime: clockTime.optional(),
    location: z.string().min(2).optional(),
    demonstration: z.boolean().default(false),
    repeats: z.enum(repeatIntervals).default('none'),
    repeatUntil: calendarDate.optional(),
  })
  .superRefine((data, ctx) => {
    datesInOrder(data, ctx);
    scheduleInOrder(data, ctx);
    requireDemonstrationLabel(data, ctx);
    if (!data.draft && data.sources.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Published events need a source for the date and details.',
        path: ['sources'],
      });
    }
    if (!data.draft && data.category === 'official' && !data.sources.some((source) => source.url)) {
      ctx.addIssue({
        code: 'custom',
        message: 'A published official listing needs a source URL.',
        path: ['sources'],
      });
    }
  });

export const volunteerSchema = z
  .object({
    ...sharedShape,
    category: z.enum(volunteerKinds),
    startDate: calendarDate,
    startTime: clockTime.optional(),
    endTime: clockTime.optional(),
    location: z.string().min(2).optional(),
    organizer: z.string().min(2),
    volunteersRequested: z.number().int().min(1).max(500),
    skills: z.string().min(2).max(200).optional(),
    confirmedCount: z.number().int().min(0).default(0),
    relatedEvent: z.string().min(1).optional(),
    status: z.enum(volunteerStatuses).default('open'),
    contactVisibility: z.enum(contactVisibilities).default('none'),
    contactLabel: z.string().min(2).max(160).optional(),
    demonstration: z.boolean().default(false),
    repeats: z.enum(repeatIntervals).default('none'),
    repeatUntil: calendarDate.optional(),
  })
  .superRefine((data, ctx) => {
    datesInOrder(data, ctx);
    scheduleInOrder(data, ctx);
    requireDemonstrationLabel(data, ctx);
    if (data.contactLabel && /@/.test(data.contactLabel)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Do not put an email address in a contact label.',
        path: ['contactLabel'],
      });
    }
    if (data.contactVisibility === 'public' && !data.contactLabel) {
      ctx.addIssue({
        code: 'custom',
        message: 'A public contact needs a label that is not a personal address.',
        path: ['contactLabel'],
      });
    }
    if (data.demonstration && data.confirmedCount !== 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'A demonstration cannot claim confirmed volunteers.',
        path: ['confirmedCount'],
      });
    }
    if (data.demonstration && (data.status === 'filled' || data.status === 'completed')) {
      ctx.addIssue({
        code: 'custom',
        message: 'A demonstration cannot be marked filled or completed.',
        path: ['status'],
      });
    }
    if (!data.draft && data.sources.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Published volunteer listings need a source for the date and details.',
        path: ['sources'],
      });
    }
  });

export const resourceSchema = z
  .object({
    ...sharedShape,
    category: z.enum(resourceCategories),
    externalUrl: z.url().optional(),
  })
  .superRefine((data, ctx) => {
    datesInOrder(data, ctx);
    if (!data.draft && !data.externalUrl) {
      ctx.addIssue({
        code: 'custom',
        message: 'Published resources need an official or primary URL.',
        path: ['externalUrl'],
      });
    }
    if (!data.draft && data.sources.length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Published resources need at least one source.',
        path: ['sources'],
      });
    }
  });

export type ArticleData = z.infer<typeof articleSchema>;
export type AnnouncementData = z.infer<typeof announcementSchema>;
export type EventData = z.infer<typeof eventSchema>;
export type VolunteerData = z.infer<typeof volunteerSchema>;
export type ResourceData = z.infer<typeof resourceSchema>;
export type CommitteeData = z.infer<typeof committeeSchema>;
export type Statement = z.infer<typeof statementSchema>;
export type OrganizationRole = z.infer<typeof organizationRoleSchema>;
export type OrganizationRelationship = z.infer<typeof organizationRelationshipSchema>;
