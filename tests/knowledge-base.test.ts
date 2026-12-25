import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { citationSources } from '../src/lib/organization/sources';
import {
  involvementTopics,
  isQuickReference,
  learningTopicGroups,
  learningTopics,
  meetingTopics,
  resourceDirectorySlugs,
  resourceGroups,
} from '../src/lib/site';

const root = path.resolve(import.meta.dirname, '..');
const articlesDir = path.join(root, 'src/content/articles');
const resourcesDir = path.join(root, 'src/content/resources');

const articles = readdirSync(articlesDir)
  .filter((file) => file.endsWith('.md'))
  .map((file) => ({ slug: file.replace(/\.md$/, ''), ...matter(readFileSync(path.join(articlesDir, file), 'utf8')) }));
const resources = readdirSync(resourcesDir)
  .filter((file) => file.endsWith('.md'))
  .map((file) => ({ slug: file.replace(/\.md$/, ''), ...matter(readFileSync(path.join(resourcesDir, file), 'utf8')) }));

const retired = ['committee-meetings', 'member-participation', 'volunteer-opportunities'];
const quickReferences = [
  'meeting-quick-reference',
  'membership-services-quick-reference',
  'motions-and-voting-quick-reference',
  'records-request-quick-reference',
  'special-meeting-quick-reference',
  'volunteer-hours-quick-reference',
  'written-new-business-quick-reference',
];

describe('knowledge base integration', () => {
  it('retires the three redundant drafts and every reference to them', () => {
    for (const slug of retired) {
      expect(existsSync(path.join(articlesDir, `${slug}.md`)), slug).toBe(false);
      for (const topics of [learningTopics, meetingTopics, involvementTopics]) {
        expect(topics.some((topic) => topic.slug === slug), slug).toBe(false);
      }
      for (const article of articles) {
        expect(article.data.related ?? [], `${article.slug} relates to ${slug}`).not.toContain(slug);
        expect(article.content, `${article.slug} links to ${slug}`).not.toMatch(new RegExp(`/(?:learn|meetings|get-involved)/${slug}/`));
      }
    }
  });

  it('groups every Learning Center topic into exactly one theme', () => {
    const grouped = learningTopicGroups.flatMap((group) => group.slugs);
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const topic of learningTopics) expect(grouped, topic.slug).toContain(topic.slug);

    const known = new Set([...learningTopics, ...meetingTopics].map((topic) => topic.slug));
    for (const slug of grouped) expect(known.has(slug), slug).toBe(true);
    expect(learningTopicGroups.map((group) => group.title)).toEqual([
      'Membership',
      'Meetings & participation',
      'Committee & officer guidance',
      'Lodge finances & oversight',
      'Site help & printable references',
    ]);
  });

  it('groups the three financial guides and lists Ways to Help under Get Involved', () => {
    const finances = learningTopicGroups.find((group) => group.id === 'finances')!;
    expect(finances.slugs).toEqual(['lodge-finances', 'understanding-financial-reports', 'financial-review-guide']);
    for (const slug of finances.slugs) {
      const article = articles.find((item) => item.slug === slug)!;
      expect(article.data.draft, slug).toBe(false);
      expect(article.data.section, slug).toBe('learning');
      expect(article.data.verifiedDate, slug).toBeTruthy();
    }
    expect(involvementTopics[0]).toMatchObject({
      slug: 'local-volunteer-initiatives',
      title: 'Ways to Help at Lacey Moose Lodge 1907',
    });
    const ways = articles.find((item) => item.slug === 'local-volunteer-initiatives')!;
    expect(ways.data).toMatchObject({ draft: false, section: 'get-involved' });
  });

  it('adds the four membership guides as published Learning Center topics', () => {
    const membership = learningTopicGroups.find((group) => group.id === 'membership')!;
    for (const slug of ['managing-your-moose-membership', 'membership-changes', 'sponsoring-a-new-member', 'moose-member-benefits']) {
      expect(membership.slugs, slug).toContain(slug);
      const article = articles.find((item) => item.slug === slug)!;
      expect(article.data.draft, slug).toBe(false);
      expect(article.data.section, slug).toBe('learning');
    }
  });

  it('adds the One Moose guides under Membership, with Understanding One Moose beside orientation', () => {
    const membership = learningTopicGroups.find((group) => group.id === 'membership')!;
    for (const slug of ['understanding-one-moose', 'women-of-the-moose', 'moose-legion-membership', 'higher-degrees-and-recognition']) {
      expect(membership.slugs, slug).toContain(slug);
      const article = articles.find((item) => item.slug === slug)!;
      expect(article.data.draft, slug).toBe(false);
      expect(article.data.section, slug).toBe('learning');
    }
    expect(membership.slugs.indexOf('understanding-one-moose')).toBe(membership.slugs.indexOf('new-member-orientation') + 1);
  });

  it('lists special meetings and the renamed records topic under Meetings', () => {
    const special = meetingTopics.find((topic) => topic.slug === 'special-meetings');
    expect(special).toMatchObject({
      title: 'Special membership meetings',
      summary: 'How to request a special meeting, how notice works, and what business may be considered.',
    });
    expect(meetingTopics.find((topic) => topic.slug === 'meeting-minutes')?.title).toBe('Financial records and meeting minutes');
    expect(meetingTopics.slice(0, 3).map((topic) => topic.slug)).toEqual([
      'general-membership-meetings',
      'written-new-business',
      'quorum-requirements',
    ]);
  });

  it('keeps the seven quick references published but out of topic lists', () => {
    const quick = articles.filter((article) => isQuickReference(article.slug)).map((article) => article.slug).sort();
    expect(quick).toEqual(quickReferences);
    const topicSlugs = [...learningTopics, ...meetingTopics, ...involvementTopics].map((topic) => topic.slug);
    for (const slug of quickReferences) {
      expect(topicSlugs, slug).not.toContain(slug);
      const article = articles.find((item) => item.slug === slug)!;
      expect(article.data.draft, slug).toBe(false);
      expect(article.data.verifiedDate, slug).toBeTruthy();
      expect(article.data.related, slug).toContain('printable-reference-guides');
    }
    const hub = articles.find((item) => item.slug === 'printable-reference-guides')!;
    for (const slug of quickReferences) expect(hub.content, slug).toContain(`/learn/${slug}/`);
  });

  it('places every resource in a group and marks the three directories', () => {
    const groupIds = new Set(resourceGroups.map((group) => group.id));
    expect(resources).toHaveLength(23);
    for (const resource of resources) {
      expect(resource.data.draft, resource.slug).toBe(false);
      expect(groupIds.has(resource.data.category), resource.slug).toBe(true);
    }
    const oneMoose = {
      'women-of-the-moose-general-laws': 'general-laws',
      'moose-legion-code': 'handbooks',
      'one-moose-faq': 'training',
      'moose-legion-and-higher-degrees': 'training',
    };
    for (const [slug, category] of Object.entries(oneMoose)) {
      expect(resources.find((resource) => resource.slug === slug)?.data.category, slug).toBe(category);
    }
    for (const slug of resourceDirectorySlugs) {
      expect(resources.some((resource) => resource.slug === slug), slug).toBe(true);
    }
  });

  it('labels the Officers’ & Committeemen’s Handbook as the 2021 edition without renaming its id', () => {
    const handbook = citationSources['handbook-2023'];
    expect(handbook.title).toContain('2021 copyright');
    expect(handbook.edition).toMatch(/^2021 copyright/);
    expect(handbook.url).toBe('https://www.mooseintl.org/wp-content/uploads/2021/06/2023-Officer-Committeemen-Handbook.pdf');
  });
});
