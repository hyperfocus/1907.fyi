import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { announcementSchema, articleSchema, eventSchema, resourceSchema, volunteerSchema } from './lib/schemas';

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

export const collections = { articles, announcements, events, resources, volunteers };
