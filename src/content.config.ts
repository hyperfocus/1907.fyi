import { defineCollection } from 'astro:content';
import { file, glob } from 'astro/loaders';
import {
  announcementSchema,
  articleSchema,
  committeeSchema,
  eventSchema,
  leadershipRoleSchema,
  leadershipRosterSchema,
  organizationRelationshipSchema,
  organizationRoleSchema,
  resourceSchema,
  volunteerSchema,
} from './lib/schemas';

const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: articleSchema,
});

const announcements = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/announcements' }),
  schema: announcementSchema,
});

const events = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/events' }),
  schema: eventSchema,
});

const resources = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/resources' }),
  schema: resourceSchema,
});

const volunteers = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/volunteers' }),
  schema: volunteerSchema,
});

/** Standing committee profiles. The file name is the committee id from General Laws §35.5. */
const committees = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/committees' }),
  schema: committeeSchema,
});

/** Offices, bodies, and special committees on the organization chart. */
const organizationRoles = defineCollection({
  loader: file('./src/content/organization/roles.yaml'),
  schema: organizationRoleSchema,
});

/** Authority and reporting links between roles, committees, and bodies. */
const organizationRelationships = defineCollection({
  loader: file('./src/content/organization/relationships.yaml'),
  schema: organizationRelationshipSchema,
});

/** Roles on the leadership directory. Role text only; no names. */
const leadershipRoles = defineCollection({
  loader: file('./src/content/organization/leadership.yaml'),
  schema: leadershipRoleSchema,
});

/** The reviewed static roster, used until the administrator-managed directory is released. */
const leadershipRoster = defineCollection({
  loader: file('./src/content/organization/leadership-roster.yaml'),
  schema: leadershipRosterSchema,
});

export const collections = {
  articles,
  announcements,
  events,
  resources,
  volunteers,
  committees,
  organizationRoles,
  organizationRelationships,
  leadershipRoles,
  leadershipRoster,
};
