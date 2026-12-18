import { defineCollection } from 'astro:content';
import { file, glob } from 'astro/loaders';
import {
  announcementSchema,
  articleSchema,
  committeeSchema,
  eventSchema,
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

export const collections = {
  articles,
  announcements,
  events,
  resources,
  volunteers,
  committees,
  organizationRoles,
  organizationRelationships,
};
