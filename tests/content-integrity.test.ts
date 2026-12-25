import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import matter from 'gray-matter';
import { announcementSchema, articleSchema, eventSchema, resourceSchema, volunteerSchema } from '../src/lib/schemas';

/** Test-only records (drafts and demonstrations) that exercise the schemas outside the application content. */
const fixtureRoot = path.join(process.cwd(), 'tests', 'fixtures', 'content');

const collections = [
  { dir: 'articles', schema: articleSchema },
  { dir: 'announcements', schema: announcementSchema },
  { dir: 'events', schema: eventSchema },
  { dir: 'resources', schema: resourceSchema },
  { dir: 'volunteers', schema: volunteerSchema },
] as const;

/** Application content plus any test fixtures for the collection. */
function collectionFiles(dir: string): string[] {
  const fixtures = path.join(fixtureRoot, dir);
  return [
    ...markdownFiles(path.join(process.cwd(), 'src', 'content', dir)),
    ...(existsSync(fixtures) ? markdownFiles(fixtures) : []),
  ];
}

const bannedInPublished = [
  /\bTODO\b/,
  /\bFIXME\b/,
  /ILLUSTRATIVE/i,
  /lorem ipsum/i,
  /\bTBD\b/,
  /Template:/,
  /Draft template/,
  /Sec\.\s*\d+/,
  /15A:\d+-\d+/,
];

function markdownFiles(directory: string): string[] {
  const entries = readdirSync(directory);
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry);
    if (statSync(fullPath).isDirectory()) {
      files.push(...markdownFiles(fullPath));
    } else if (entry.endsWith('.md')) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('content integrity', () => {
  for (const collection of collections) {
    const files = collectionFiles(collection.dir);

    it(`validates every ${collection.dir} file`, () => {
      expect(files.length).toBeGreaterThan(0);
      const slugs = new Set<string>();
      for (const file of files) {
        const raw = readFileSync(file, 'utf8');
        const parsed = matter(raw);
        const result = collection.schema.safeParse(parsed.data);
        expect(result.success, `${file}\n${JSON.stringify(result.success ? '' : result.error.issues)}`).toBe(true);
        if (!result.success) continue;
        const slug = path.basename(file, '.md');
        expect(slugs.has(slug), `Duplicate slug ${slug}`).toBe(false);
        slugs.add(slug);
        if (!result.data.draft) {
          for (const pattern of bannedInPublished) {
            expect(parsed.content, `${file} matches ${pattern}`).not.toMatch(pattern);
          }
        }
      }
    });
  }

  it('keeps demonstration volunteer records from claiming a commitment', () => {
    const eventSlugs = new Set(collectionFiles('events').map((file) => path.basename(file, '.md')));
    const volunteers = collectionFiles('volunteers');
    expect(volunteers.length).toBeGreaterThan(0);
    for (const file of volunteers) {
      const parsed = matter(readFileSync(file, 'utf8'));
      const result = volunteerSchema.parse(parsed.data);
      if (result.demonstration) {
        expect(result.confirmedCount, file).toBe(0);
        expect(['filled', 'completed']).not.toContain(result.status);
      }
      if (result.relatedEvent) {
        expect(eventSlugs.has(result.relatedEvent), `${file} relatedEvent ${result.relatedEvent}`).toBe(true);
      }
      if (result.contactVisibility === 'organizers-only' && result.contactLabel) {
        expect(parsed.content, file).not.toContain(result.contactLabel);
      }
      if (!result.draft) {
        expect(parsed.content, file).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      }
    }
  });

  it('points related slugs at a file in the same collection', () => {
    for (const collection of collections) {
      const files = collectionFiles(collection.dir);
      const slugs = new Set(files.map((file) => path.basename(file, '.md')));
      for (const file of files) {
        const parsed = matter(readFileSync(file, 'utf8'));
        const related = Array.isArray(parsed.data.related) ? parsed.data.related : [];
        for (const slug of related) {
          expect(slugs.has(String(slug)), `${file} related slug ${slug}`).toBe(true);
        }
      }
    }
  });
});
