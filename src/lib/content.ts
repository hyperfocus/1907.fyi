import { getCollection } from 'astro:content';
import { occurrencesFor, sortOccurrences, type CalendarOccurrence, type Schedulable } from './calendar';
import { getCommittees } from './organization/model';
import { isVisible } from './publish';
import type { AnnouncementData, ArticleData, ArticleSection, EventData, ResourceData, VolunteerData } from './schemas';
import { ourLodge, sectionMeta } from './site';

interface ContentEntry<Data extends { title: string; description: string; draft: boolean }> {
  id: string;
  body?: string;
  data: Data;
  filePath?: string;
}

export type ArticleEntry = ContentEntry<ArticleData>;
export type AnnouncementEntry = ContentEntry<AnnouncementData>;
export type EventEntry = ContentEntry<EventData>;
export type VolunteerEntry = ContentEntry<VolunteerData>;
export type ResourceEntry = ContentEntry<ResourceData>;

export interface Listed<T extends { data: { title: string; description: string; draft: boolean } }> {
  entry: T;
  slug: string;
  href: string;
}

export type ArticleItem = Listed<ArticleEntry>;

export function slugFromId(id: string): string {
  const base = id.split('/').pop() ?? id;
  return base.replace(/\.md$/i, '');
}

function byUpdatedDesc<T extends { entry: { data: { updatedDate: string; title: string } } }>(a: T, b: T): number {
  const byDate = b.entry.data.updatedDate.localeCompare(a.entry.data.updatedDate);
  return byDate === 0 ? a.entry.data.title.localeCompare(b.entry.data.title) : byDate;
}

export async function getArticles(): Promise<ArticleItem[]> {
  const entries = (await getCollection('articles')) as ArticleEntry[];
  return entries
    .filter((entry) => isVisible(entry.data.draft, import.meta.env.PROD))
    .map((entry) => toArticle(entry))
    .sort(byUpdatedDesc);
}

export async function getArticlesBySection(section: ArticleSection) {
  const articles = await getArticles();
  return articles.filter((article) => article.entry.data.section === section);
}

/** Articles whose URL is owned by a dedicated route instead of src/pages/<section>/[slug].astro. */
export const dedicatedArticleRoutes: Partial<Record<ArticleSection, readonly string[]>> = {
  'get-involved': ['committees'],
  learning: ['organization', 'committee-startup-guide', 'committee-templates', 'leadership-directory'],
};

/** Articles rendered by the generic section route. */
export async function getGenericArticles(section: ArticleSection) {
  const reserved = dedicatedArticleRoutes[section] ?? [];
  return (await getArticlesBySection(section)).filter((article) => !reserved.includes(article.slug));
}

export async function getArticle(section: ArticleSection, slug: string | undefined) {
  if (!slug) return undefined;
  const articles = await getArticlesBySection(section);
  return articles.find((article) => article.slug === slug);
}

export async function getAnnouncements() {
  const entries = (await getCollection('announcements')) as AnnouncementEntry[];
  return entries
    .filter((entry) => isVisible(entry.data.draft, import.meta.env.PROD))
    .map((entry) => ({
      entry,
      slug: slugFromId(entry.id),
      href: `/updates/${slugFromId(entry.id)}/`,
    }))
    .sort(byUpdatedDesc);
}

export async function getAnnouncement(slug: string | undefined) {
  if (!slug) return undefined;
  const items = await getAnnouncements();
  return items.find((item) => item.slug === slug);
}

export async function getEvents() {
  const entries = (await getCollection('events')) as EventEntry[];
  return entries
    .filter((entry) => isVisible(entry.data.draft, import.meta.env.PROD))
    .map((entry) => ({
      entry,
      slug: slugFromId(entry.id),
      href: `/calendar/${slugFromId(entry.id)}/`,
    }))
    .sort((a, b) => a.entry.data.startDate.localeCompare(b.entry.data.startDate) || a.entry.data.title.localeCompare(b.entry.data.title));
}

export async function getEvent(slug: string | undefined) {
  if (!slug) return undefined;
  const items = await getEvents();
  return items.find((item) => item.slug === slug);
}

export async function getVolunteers() {
  const entries = (await getCollection('volunteers')) as VolunteerEntry[];
  return entries
    .filter((entry) => isVisible(entry.data.draft, import.meta.env.PROD))
    .map((entry) => ({
      entry,
      slug: slugFromId(entry.id),
      href: `/volunteer/${slugFromId(entry.id)}/`,
    }))
    .sort((a, b) => a.entry.data.startDate.localeCompare(b.entry.data.startDate) || a.entry.data.title.localeCompare(b.entry.data.title));
}

export async function getVolunteer(slug: string | undefined) {
  if (!slug) return undefined;
  const items = await getVolunteers();
  return items.find((item) => item.slug === slug);
}

export async function getCalendarOccurrences(): Promise<CalendarOccurrence[]> {
  const [events, volunteers] = await Promise.all([getEvents(), getVolunteers()]);
  const scheduled: Schedulable[] = [
    ...events.map((item) => {
      const data = item.entry.data;
      const source = data.sources[0];
      return {
        id: item.slug,
        title: data.title,
        description: data.description,
        category: data.category,
        startDate: data.startDate,
        startTime: data.startTime,
        endTime: data.endTime,
        location: data.location,
        href: item.href,
        demonstration: data.demonstration,
        repeats: data.repeats,
        repeatUntil: data.repeatUntil,
        official: data.category === 'official',
        sourceTitle: source?.title,
        sourceUrl: source?.url,
      } satisfies Schedulable;
    }),
    ...volunteers.map((item) => {
      const data = item.entry.data;
      const source = data.sources[0];
      return {
        id: item.slug,
        title: data.title,
        description: data.description,
        category: 'volunteer' as const,
        startDate: data.startDate,
        startTime: data.startTime,
        endTime: data.endTime,
        location: data.location,
        href: item.href,
        demonstration: data.demonstration,
        repeats: data.repeats,
        repeatUntil: data.repeatUntil,
        official: false,
        sourceTitle: source?.title,
        sourceUrl: source?.url,
        status: data.status,
        volunteersRequested: data.volunteersRequested,
        confirmedCount: data.confirmedCount,
      } satisfies Schedulable;
    }),
  ];
  return sortOccurrences(scheduled.flatMap(occurrencesFor));
}

export async function getResources() {
  const entries = (await getCollection('resources')) as ResourceEntry[];
  return entries
    .filter((entry) => isVisible(entry.data.draft, import.meta.env.PROD))
    .map((entry) => ({
      entry,
      slug: slugFromId(entry.id),
      href: `/resources/${slugFromId(entry.id)}/`,
    }))
    .sort((a, b) => a.entry.data.title.localeCompare(b.entry.data.title));
}

export async function getResource(slug: string | undefined) {
  if (!slug) return undefined;
  const items = await getResources();
  return items.find((item) => item.slug === slug);
}

export async function getSearchDocuments() {
  const [articles, announcements, events, resources, volunteers, committees] = await Promise.all([
    getArticles(),
    getAnnouncements(),
    getEvents(),
    getResources(),
    getVolunteers(),
    getCommittees(),
  ]);

  return [
    ...articles.map((item) => ({
      title: item.entry.data.title,
      description: item.entry.data.description,
      href: item.href,
      kind: sectionMeta[item.entry.data.section].label,
    })),
    ...announcements.map((item) => ({
      title: item.entry.data.title,
      description: item.entry.data.description,
      href: item.href,
      kind: 'Member update',
    })),
    ...events.map((item) => ({
      title: item.entry.data.title,
      description: item.entry.data.description,
      href: item.href,
      kind: 'Calendar',
    })),
    ...volunteers.map((item) => ({
      title: item.entry.data.title,
      description: item.entry.data.description,
      href: item.href,
      kind: 'Volunteer opportunity',
    })),
    ...resources.map((item) => ({
      title: item.entry.data.title,
      description: item.entry.data.description,
      href: item.href,
      kind: 'Resource',
    })),
    ...committees.map((item) => ({
      title: `${item.data.name} Committee`,
      description: `${item.data.summary} Topics: ${item.data.keywords.join(', ')}.`,
      href: item.href,
      kind: 'Committee',
    })),
    { title: 'Calendar', description: 'Official lodge business, social events, volunteer opportunities, committee activities, and other events.', href: '/calendar/', kind: 'Section' },
    { title: 'Volunteer opportunities', description: 'Requests for help that do not require a committee seat. Sign in to sign up or cancel.', href: '/volunteer/', kind: 'Section' },
    { title: ourLodge.label, description: ourLodge.description, href: ourLodge.href, kind: 'Section' },
    { title: 'Updates', description: 'Spotlight history, previously featured guides, announcements, educational posts and community news.', href: '/updates/', kind: 'Section' },
    { title: 'Resource Center', description: 'Official laws, Social Quarters rules, handbooks, and public references.', href: '/resources/', kind: 'Section' },
    { title: 'Meetings', description: sectionMeta.meetings.lede, href: '/meetings/', kind: 'Section' },
    { title: 'Learning Center', description: sectionMeta.learning.lede, href: '/learn/', kind: 'Section' },
    { title: 'Get Involved', description: sectionMeta['get-involved'].lede, href: '/get-involved/', kind: 'Section' },
    { title: 'About 1907.fyi', description: sectionMeta.about.lede, href: '/about/', kind: 'Section' },
    { title: 'Install 1907.fyi', description: 'Add this site to your home screen on Android or iPhone.', href: '/install/', kind: 'Section' },
  ];
}

function toArticle(entry: ArticleEntry): ArticleItem {
  const slug = slugFromId(entry.id);
  return {
    entry,
    slug,
    href: `${sectionMeta[entry.data.section].href}${slug}/`,
  };
}
