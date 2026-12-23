import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  PORTRAIT,
  checkPortraitDimensions,
  checkPortraitFile,
  containsContactDetails,
  leaderPublicationState,
  leaderSlots,
  newPortraitId,
  portraitCrop,
  portraitUrl,
  projectPublicLeader,
  publicPortraitPath,
  sniffImageType,
  stagingPortraitPath,
  validateLeaderText,
  validatePortraitAlt,
  PORTRAIT_ID_PATTERN,
  type LeaderDraftRecord,
} from '../src/lib/leadership/model';
import { LEADERSHIP_ROSTER_RELEASE } from '../src/lib/leadership/config';
import { leadershipRoleSchema, leadershipRosterSchema } from '../src/lib/schemas';
import { adminRoutes, canAccessAdminPath } from '../src/lib/access';
import { learningTopicGroups, learningTopics } from '../src/lib/site';
const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const roles = (parse(read('src/content/organization/leadership.yaml')) as unknown[]).map((raw) => leadershipRoleSchema.parse(raw));
const roster = (parse(read('src/content/organization/leadership-roster.yaml')) as unknown[]).map((raw) =>
  leadershipRosterSchema.parse(raw),
);

function draft(overrides: Partial<LeaderDraftRecord> = {}): LeaderDraftRecord {
  return {
    slot: 'president',
    personRef: 'p_abcdef123456',
    displayName: 'Test Person',
    service: 'Lodge service text.',
    recognition: null,
    professional: null,
    community: null,
    civic: null,
    portraitId: null,
    portraitFormat: null,
    portraitAlt: null,
    portraitPermission: false,
    publishedVersion: null,
    version: 1,
    lastAuditId: 'oa_abcdefgh',
    updatedAt: null,
    ...overrides,
  };
}

describe('leadership directory content', () => {
  it('lists every seat exactly once, in board then operations order', () => {
    const seats = roles.flatMap((role) => role.seats);
    expect([...seats].sort()).toEqual([...leaderSlots].sort());
    expect(roles.map((role) => role.id)).toEqual([
      'president',
      'vice-president',
      'administrator',
      'treasurer',
      'chaplain',
      'junior-past-president',
      'trustees',
      'social-quarters-manager',
    ]);
    expect(roles.find((role) => role.id === 'social-quarters-manager')).toMatchObject({ section: 'operations' });
    expect(roles.find((role) => role.id === 'social-quarters-manager')?.roleId).toBeUndefined();
    expect(roles.filter((role) => role.section === 'board')).toHaveLength(7);
  });

  it('keeps names and terms out of the role text', () => {
    const text = read('src/content/organization/leadership.yaml');
    for (const entry of roster) expect(text).not.toContain(entry.displayName);
    expect(text).not.toMatch(/\b(one|two|three)-year trustee\b/i);
    expect(text).not.toMatch(/vacanc|open position|candidate|election|nominat/i);
  });

  it('links each role to its Moose University pathway and keeps citations on roles', () => {
    const nodes = Object.fromEntries(roles.map((role) => [role.id, role.mooseUniversity.url]));
    expect(nodes).toEqual({
      president: 'https://mooseu.mooseintl.org/node/19',
      'vice-president': 'https://mooseu.mooseintl.org/node/28',
      administrator: 'https://mooseu.mooseintl.org/node/18',
      treasurer: 'https://mooseu.mooseintl.org/node/20',
      chaplain: 'https://mooseu.mooseintl.org/node/25',
      'junior-past-president': 'https://mooseu.mooseintl.org/node/29',
      trustees: 'https://mooseu.mooseintl.org/node/27',
      'social-quarters-manager': 'https://mooseu.mooseintl.org/node/26',
    });
    expect(roles.filter((role) => role.section === 'board').every((role) => role.citation?.startsWith('General Laws'))).toBe(true);
  });

  it('holds the reviewed roster with exact spellings and no contact details', () => {
    expect(Object.fromEntries(roster.map((entry) => [entry.id, entry.displayName]))).toEqual({
      president: 'Warren Smith',
      'vice-president': 'Joe Pandorf',
      administrator: 'Bobby Brown',
      treasurer: 'Louisa Rebecca Kasper',
      chaplain: 'Rich Smith',
      'junior-past-president': 'Dan Cortese',
      'trustee-a': 'Anthony Naia',
      'trustee-b': 'John DiNicola',
      'social-quarters-manager': 'Nicole Nielsen',
    });
    expect(roster.some((entry) => entry.id === 'trustee-c')).toBe(false);
    const text = read('src/content/organization/leadership-roster.yaml');
    expect(text).not.toMatch(/facebook|@|https?:|sergeant/i);
  });

  it('keeps names and biographies out of the article body, so the roster has one source', () => {
    const article = read('src/content/articles/leadership-directory.md');
    for (const entry of roster) expect(article).not.toContain(entry.displayName);
    expect(article).not.toContain('Keller Williams');
    expect(article).toContain('## Appointed officer roles');
  });

  it('ships the static roster until the live directory is approved', () => {
    expect(LEADERSHIP_ROSTER_RELEASE).toBe('static');
  });

  it('is reachable from the Learning Center and has a dedicated route', () => {
    expect(learningTopics.find((topic) => topic.slug === 'leadership-directory')?.title).toBe('Lodge leadership');
    expect(learningTopicGroups.find((group) => group.id === 'committees-officers')?.slugs).toContain('leadership-directory');
    expect(read('src/lib/content.ts')).toMatch(/learning: \[[^\]]*'leadership-directory'/);
    expect(read('src/content/articles/organization.md')).toContain('/learn/leadership-directory/');
  });

  it('limits the administrator screen to administrators', () => {
    expect(adminRoutes.find((route) => route.href === '/admin/leadership/')?.roles).toEqual(['administrator']);
    expect(canAccessAdminPath('/admin/leadership/', 'administrator')).toBe(true);
    for (const role of ['member', 'event-publisher', 'volunteer-organizer'] as const) {
      expect(canAccessAdminPath('/admin/leadership/', role)).toBe(false);
    }
  });
});

describe('leadership text validation', () => {
  it('normalizes names and biography and drops empty fields', () => {
    const result = validateLeaderText({ displayName: '  Louisa   Rebecca Kasper ', bio: { service: '  Trustee.  ', civic: '   ' } });
    expect(result.value).toEqual({
      displayName: 'Louisa Rebecca Kasper',
      bio: { service: 'Trustee.', recognition: null, professional: null, community: null, civic: null },
    });
  });

  it('accepts apostrophes and hyphens and refuses empty or symbolic names', () => {
    expect(validateLeaderText({ displayName: "Mary O'Neil-Smith", bio: {} }).value).not.toBeNull();
    expect(validateLeaderText({ displayName: '', bio: {} }).errors.displayName).toBeTruthy();
    expect(validateLeaderText({ displayName: '<b>X</b>', bio: {} }).errors.displayName).toBeTruthy();
    expect(validateLeaderText({ displayName: 'x'.repeat(81), bio: {} }).errors.displayName).toBeTruthy();
  });

  it('refuses contact details, links and markup in biography fields', () => {
    for (const text of ['Email me at a@b.com', 'See https://example.com', 'www.example.com', 'Call 609-555-1212', '<script>x</script>']) {
      expect(containsContactDetails(text)).toBe(true);
      expect(validateLeaderText({ displayName: 'Test Person', bio: { community: text } }).errors.community).toBeTruthy();
    }
    expect(containsContactDetails('Trustee, 2021–2024; current Treasurer.')).toBe(false);
    expect(validateLeaderText({ displayName: 'Test Person', bio: { service: 'x'.repeat(501) } }).errors.service).toBeTruthy();
  });

  it('requires a short, plain photo description', () => {
    expect(validatePortraitAlt('Portrait of the President').value).toBe('Portrait of the President');
    expect(validatePortraitAlt('   ').error).toBeTruthy();
    expect(validatePortraitAlt('x'.repeat(201)).error).toBeTruthy();
    expect(validatePortraitAlt('see https://x.test').error).toBeTruthy();
  });
});

describe('portrait checks', () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

  it('identifies JPEG, PNG and WebP by their bytes and nothing else', () => {
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffImageType(bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')))).toBe('image/webp');
    expect(sniffImageType(bytes(...ascii('<svg xmlns="http://www.w3.org/2000/svg">')))).toBeNull();
    expect(sniffImageType(bytes(...ascii('GIF89a')))).toBeNull();
    expect(sniffImageType(bytes(...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE')))).toBeNull();
    expect(sniffImageType(bytes())).toBeNull();
  });

  it('rejects empty, oversized and unrecognized files regardless of the claimed type', () => {
    expect(checkPortraitFile({ size: 0, type: 'image/jpeg' }, 'image/jpeg').ok).toBe(false);
    expect(checkPortraitFile({ size: PORTRAIT.maxUploadBytes + 1, type: 'image/jpeg' }, 'image/jpeg').ok).toBe(false);
    expect(checkPortraitFile({ size: 1000, type: 'image/jpeg' }, null).ok).toBe(false);
    expect(checkPortraitFile({ size: 1000, type: 'image/svg+xml' }, null).ok).toBe(false);
    expect(checkPortraitFile({ size: 1000, type: '' }, 'image/png').ok).toBe(true);
  });

  it('bounds the decoded dimensions', () => {
    expect(checkPortraitDimensions(1200, 1600).ok).toBe(true);
    expect(checkPortraitDimensions(200, 1600).ok).toBe(false);
    expect(checkPortraitDimensions(9000, 1600).ok).toBe(false);
    expect(checkPortraitDimensions(7000, 7000).ok).toBe(false);
    expect(checkPortraitDimensions(Number.NaN, 400).ok).toBe(false);
  });

  it('crops a 4:5 rectangle inside the image at any focus and zoom', () => {
    for (const [w, h] of [
      [1200, 1600],
      [1600, 900],
      [500, 500],
    ]) {
      for (const focus of [0, 0.4, 1]) {
        for (const zoom of [1, 2, 3, 5]) {
          const crop = portraitCrop(w, h, focus, focus, zoom);
          expect(crop.sx).toBeGreaterThanOrEqual(0);
          expect(crop.sy).toBeGreaterThanOrEqual(0);
          expect(crop.sx + crop.sw).toBeLessThanOrEqual(w);
          expect(crop.sy + crop.sh).toBeLessThanOrEqual(h);
          expect(crop.sw / crop.sh).toBeCloseTo(0.8, 1);
        }
      }
    }
    expect(portraitCrop(1600, 900).sh).toBe(900);
  });

  it('issues portrait ids that the rules accept', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newPortraitId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(PORTRAIT_ID_PATTERN);
  });
});

describe('publication', () => {
  it('tracks unpublished, published and changed entries', () => {
    expect(leaderPublicationState({ version: 1, publishedVersion: null })).toBe('unpublished');
    expect(leaderPublicationState({ version: 3, publishedVersion: 3 })).toBe('published');
    expect(leaderPublicationState({ version: 4, publishedVersion: 3 })).toBe('changes-pending');
  });

  it('projects only display fields, never the person reference, versions or audit data', () => {
    const projection = projectPublicLeader(
      draft({ portraitId: 'abcdefghijkl', portraitFormat: 'webp', portraitAlt: 'Portrait', portraitPermission: true }),
    );
    expect(Object.keys(projection).sort()).toEqual(
      ['civic', 'community', 'displayName', 'portraitAlt', 'portraitPath', 'professional', 'recognition', 'service', 'slot'].sort(),
    );
    expect(projection.portraitPath).toBe('leadershipPortraits/public/president/p_abcdef123456/abcdefghijkl.webp');
    expect(projectPublicLeader(draft()).portraitPath).toBeNull();
    expect(projectPublicLeader(draft()).portraitAlt).toBeNull();
  });

  it('separates private staging from public derivatives', () => {
    expect(stagingPortraitPath('trustee-a', 'p_x12345678', 'abcdefghijkl', 'jpeg')).toBe(
      'leadershipPortraits/staging/trustee-a/p_x12345678/abcdefghijkl.jpg',
    );
    expect(publicPortraitPath('trustee-a', 'p_x12345678', 'abcdefghijkl', 'webp')).toBe(
      'leadershipPortraits/public/trustee-a/p_x12345678/abcdefghijkl.webp',
    );
  });

  it('builds tokenless Storage URLs', () => {
    const url = portraitUrl('fyi-7fa4a.appspot.com', 'leadershipPortraits/public/president/p_1/a.webp');
    expect(url).toBe(
      'https://firebasestorage.googleapis.com/v0/b/fyi-7fa4a.appspot.com/o/leadershipPortraits%2Fpublic%2Fpresident%2Fp_1%2Fa.webp?alt=media',
    );
    expect(url).not.toContain('token');
  });
});
