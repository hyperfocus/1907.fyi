import { z } from 'astro/zod';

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

export const committeeProfileSchema = z.object({
  id: z.string().regex(/^[a-z]+(?:-[a-z]+)*$/),
  name: z.string().min(2),
  task: z.string().min(2),
  pages: z.string().regex(/^\d+(?:–\d+)?$/),
  purpose: z.string().min(20),
  structure: z.string().min(20),
  help: z.string().min(12),
  law: z.string().min(5).optional(),
}).strict();

export const articleSchema = z
  .object({
    ...sharedShape,
    section: z.enum(articleSections),
    committeeProfiles: z.array(committeeProfileSchema).length(11)
      .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length, 'Duplicate committee ID')
      .optional(),
    authority: z.enum(authorityLevels),
    authorityNotes: z
      .array(
        z.object({
          level: z.enum(authorityLevels),
          summary: z.string().min(8),
        }),
      )
      .default([]),
    featured: z.boolean().default(false),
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
  data: { demonstration: boolean; title: string; description: string },
  ctx: { addIssue: (issue: { code: 'custom'; message: string; path: string[] }) => void },
) {
  if (!data.demonstration) return;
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
