import { describe, expect, it } from 'vitest';
import {
  announcementInputSchema,
  containsUnsafeMarkup,
  electionContentMatches,
  parseAnnouncementInput,
  resolveExpiresAtInput,
  resolvePublishAtInput,
  scheduleWindowError,
  toAnnouncementFirestorePayload,
} from '../src/lib/announcements/validate';
import { ANNOUNCEMENT_NEVER_EXPIRES_ISO } from '../src/lib/announcements/types';

function input(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Kitchen closed for cleaning',
    summary: 'The kitchen will be closed Saturday morning for deep cleaning.',
    body: 'The kitchen reopens at noon.\n\n- Bring your own coffee',
    category: 'announcement',
    origin: 'independent',
    status: 'draft',
    pinned: false,
    publishAt: null,
    expiresAt: null,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    ...overrides,
  };
}

function issuePaths(raw: unknown): string[] {
  const result = announcementInputSchema.safeParse(raw);
  if (result.success) return [];
  return result.error.issues.map((issue) => String(issue.path[0]));
}

describe('announcement validation', () => {
  it('accepts an unverified draft', () => {
    expect(issuePaths(input())).toEqual([]);
  });

  it('requires verification and a verified date to publish', () => {
    expect(issuePaths(input({ status: 'published' }))).toEqual(
      expect.arrayContaining(['verificationStatus', 'verifiedDate']),
    );
    expect(issuePaths(input({ status: 'published', verificationStatus: 'verified', verifiedDate: '2026-12-16' }))).toEqual([]);
  });

  it('requires a verified date whenever verification is Verified', () => {
    expect(issuePaths(input({ verificationStatus: 'verified' }))).toContain('verifiedDate');
    expect(issuePaths(input({ verificationStatus: 'verified', verifiedDate: '2026-02-30' }))).toContain('verifiedDate');
  });

  it('requires an https source for published lodge-official announcements', () => {
    const base = { status: 'published', origin: 'lodge-official', verificationStatus: 'verified', verifiedDate: '2026-12-16' };
    expect(issuePaths(input(base))).toContain('sourceUrl');
    expect(issuePaths(input({ ...base, sourceUrl: 'http://example.org/notice' }))).toContain('sourceUrl');
    expect(issuePaths(input({ ...base, sourceUrl: 'https://example.org/notice' }))).toEqual([]);
    // Drafts may be saved before the source is found.
    expect(issuePaths(input({ origin: 'lodge-official' }))).toEqual([]);
  });

  it('requires expiresAt after publishAt', () => {
    expect(
      issuePaths(input({ publishAt: '2027-01-02T15:00:00.000Z', expiresAt: '2027-01-02T15:00:00.000Z' })),
    ).toContain('expiresAt');
    expect(
      issuePaths(input({ publishAt: '2027-01-02T15:00:00.000Z', expiresAt: '2027-01-01T15:00:00.000Z' })),
    ).toContain('expiresAt');
    expect(issuePaths(input({ publishAt: '2027-01-02T15:00:00.000Z', expiresAt: '2027-01-03T15:00:00Z' }))).toEqual([]);
    expect(issuePaths(input({ publishAt: 'next tuesday' }))).toContain('publishAt');
  });

  it('rejects active markup but allows ordinary text and Markdown', () => {
    expect(issuePaths(input({ body: 'Hello <script>alert(1)</script> world' }))).toContain('body');
    expect(issuePaths(input({ body: 'See [this](javascript:alert(1)) now please' }))).toContain('body');
    expect(issuePaths(input({ body: '<img src=x onerror=alert(1)> picture' }))).toContain('body');
    expect(issuePaths(input({ title: '<iframe src=x>' }))).toContain('title');
    expect(containsUnsafeMarkup('Tickets: one = $5, fewer than <5 seats, 3 > 2')).toBe(false);
    expect(containsUnsafeMarkup('## Details\n- **Bring** a dish\n[Notice](https://example.org)')).toBe(false);
  });

  it('flags likely election content for an admin warning', () => {
    expect(electionContentMatches('Meet the candidates', 'Nominations close Friday')).toEqual(
      expect.arrayContaining(['candidate', 'nomination']),
    );
    expect(electionContentMatches('Vote for Pat', null, 'Open positions this year')).toEqual(
      expect.arrayContaining(['vote for', 'open position']),
    );
    expect(electionContentMatches('Kitchen closed for cleaning')).toEqual([]);
  });

  it('resolves blank schedule inputs to commit time and the never-expires sentinel', () => {
    expect(resolvePublishAtInput(null)).toBeNull();
    expect(resolvePublishAtInput('2027-01-02T15:00:00.000Z')?.toISOString()).toBe('2027-01-02T15:00:00.000Z');
    expect(resolveExpiresAtInput(null).toISOString()).toBe(ANNOUNCEMENT_NEVER_EXPIRES_ISO);
  });

  it('checks the schedule window against now when publishing immediately', () => {
    const now = Date.parse('2027-01-01T12:00:00Z');
    expect(scheduleWindowError(null, new Date('2027-01-01T11:00:00Z'), now)).toMatch(/already in the past/);
    expect(scheduleWindowError(null, new Date('2027-01-01T13:00:00Z'), now)).toBeNull();
    expect(scheduleWindowError(new Date('2027-01-02T00:00:00Z'), new Date('2027-01-01T13:00:00Z'), now)).toMatch(
      /after the publish time/,
    );
  });

  it('builds a payload without administrative fields and with trimmed text', () => {
    const parsed = parseAnnouncementInput(input({ title: '  Kitchen closed  ', sourceUrl: 'https://example.org/x' }));
    const payload = toAnnouncementFirestorePayload(
      parsed,
      { createdAt: 'c', updatedAt: 'u' },
      { publishAt: 'p', expiresAt: 'e' },
    );
    expect(payload.title).toBe('Kitchen closed');
    expect(payload.publishAt).toBe('p');
    expect(payload.expiresAt).toBe('e');
    expect(Object.keys(payload).sort()).toEqual(
      [
        'body',
        'category',
        'createdAt',
        'expiresAt',
        'groupId',
        'origin',
        'pinned',
        'publishAt',
        'sourceType',
        'sourceUrl',
        'status',
        'summary',
        'title',
        'updatedAt',
        'verificationStatus',
        'verifiedDate',
      ].sort(),
    );
    expect(payload.groupId).toBeNull();
  });

  it('accepts a related standing committee or local group and rejects other ids', () => {
    expect(issuePaths(input({ groupId: 'activities' }))).toEqual([]);
    expect(issuePaths(input({ groupId: 'local-coffee-club' }))).toEqual([]);
    expect(issuePaths(input({ groupId: null }))).toEqual([]);
    expect(issuePaths(input({ groupId: 'Not A Group' }))).toContain('groupId');
    expect(issuePaths(input({ groupId: 7 }))).toContain('groupId');
    const payload = toAnnouncementFirestorePayload(
      parseAnnouncementInput(input({ groupId: 'activities' })),
      { createdAt: 'c', updatedAt: 'u' },
      { publishAt: 'p', expiresAt: 'e' },
    );
    expect(payload.groupId).toBe('activities');
  });
});
