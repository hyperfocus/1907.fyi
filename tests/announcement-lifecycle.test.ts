import { describe, expect, it } from 'vitest';
import {
  announcementActionForTransition,
  announcementAuditMatchesTransition,
  announcementTransitionAllowed,
  isStaleAnnouncementError,
  StaleAnnouncementError,
} from '../src/lib/announcements/lifecycle';

describe('announcement lifecycle', () => {
  it('allows supported status transitions and blocks the rest', () => {
    expect(announcementTransitionAllowed(null, 'draft')).toBe(true);
    expect(announcementTransitionAllowed(null, 'published')).toBe(true);
    expect(announcementTransitionAllowed(null, 'archived')).toBe(false);

    expect(announcementTransitionAllowed('draft', 'draft')).toBe(true);
    expect(announcementTransitionAllowed('draft', 'published')).toBe(true);
    expect(announcementTransitionAllowed('draft', 'archived')).toBe(true);

    expect(announcementTransitionAllowed('published', 'published')).toBe(true);
    expect(announcementTransitionAllowed('published', 'draft')).toBe(true);
    expect(announcementTransitionAllowed('published', 'archived')).toBe(true);

    expect(announcementTransitionAllowed('archived', 'archived')).toBe(true);
    expect(announcementTransitionAllowed('archived', 'draft')).toBe(false);
    expect(announcementTransitionAllowed('archived', 'published')).toBe(false);
  });

  it('maps transitions to audit actions', () => {
    expect(announcementActionForTransition(null, 'draft')).toBe('create');
    expect(announcementActionForTransition(null, 'published')).toBe('create');
    expect(announcementActionForTransition('draft', 'draft')).toBe('update');
    expect(announcementActionForTransition('draft', 'published')).toBe('publish');
    expect(announcementActionForTransition('published', 'draft')).toBe('unpublish');
    expect(announcementActionForTransition('draft', 'archived')).toBe('archive');
    expect(announcementActionForTransition('published', 'archived')).toBe('archive');
    expect(() => announcementActionForTransition(null, 'archived')).toThrow(/must start/);
    expect(() => announcementActionForTransition('archived', 'draft')).toThrow(/Unsupported/);
  });

  it('validates audit action and before/after against the transition', () => {
    expect(announcementAuditMatchesTransition('create', null, 'draft')).toBe(true);
    expect(announcementAuditMatchesTransition('update', 'draft', 'draft')).toBe(true);
    expect(announcementAuditMatchesTransition('publish', 'draft', 'published')).toBe(true);
    expect(announcementAuditMatchesTransition('unpublish', 'published', 'draft')).toBe(true);
    expect(announcementAuditMatchesTransition('archive', 'published', 'archived')).toBe(true);

    expect(announcementAuditMatchesTransition('update', 'draft', 'published')).toBe(false);
    expect(announcementAuditMatchesTransition('publish', 'published', 'draft')).toBe(false);
    expect(announcementAuditMatchesTransition('create', 'draft', 'draft')).toBe(false);
    expect(announcementAuditMatchesTransition('archive', null, 'archived')).toBe(false);
  });

  it('recognizes stale announcement errors by instance or code', () => {
    const error = new StaleAnnouncementError();
    expect(isStaleAnnouncementError(error)).toBe(true);
    expect(isStaleAnnouncementError({ code: 'announcement-stale' })).toBe(true);
    expect(isStaleAnnouncementError(new Error('other'))).toBe(false);
  });
});
