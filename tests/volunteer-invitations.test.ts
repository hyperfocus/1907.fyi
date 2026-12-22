import { describe, expect, it } from 'vitest';
import {
  findVolunteersGroupIds,
  planCoordinatorGrant,
  planCoordinatorRemoval,
} from '../src/lib/organization/operations/admin-access';
import { FIND_VOLUNTEERS_CAPABILITY, type OrganizationGrantRecord } from '../src/lib/organization/operations/types';
import {
  INVITATION_LIMITS,
  invitationDisplayStatus,
  invitationIdFor,
  invitationOutcomeNote,
  invitationPreviewText,
  invitationStatusLabels,
  myInvitationOutcomeNote,
  invitationSponsorCurrent,
  invitationStaffing,
  matchesDiscoveryFilters,
  opportunityStillInvitable,
  sponsorChangeInvitationsNote,
  suggestedRoleState,
  validateInvitationMessage,
  type DiscoveryRow,
} from '../src/lib/volunteers/invitations';
import { emptySkillsInput, validateVolunteerSkills } from '../src/lib/volunteers/skills';

const NOW = Date.UTC(2027, 2, 1);
const future = { toMillis: () => NOW + 86_400_000 };
const past = { toMillis: () => NOW - 1 };

const kitchen = {
  roles: {
    cook: { name: 'Cook', description: null, capacity: 2, order: 0 },
    server: { name: 'Server', description: null, capacity: 1, order: 1 },
  },
  roleConfirmed: { cook: 1, server: 1 },
  volunteersRequested: 3,
  confirmedCount: 2,
};

const row = (overrides: Partial<DiscoveryRow> = {}): DiscoveryRow => ({
  uid: 'u1',
  profileId: `p${'a'.repeat(15)}`,
  displayName: 'Fictional Cook',
  skills: { cooking: 'some' },
  activities: ['kitchen'],
  commitments: ['one-time'],
  availability: ['weekday-evenings'],
  ...overrides,
});

describe('invitation status', () => {
  it('derives "No longer available" for pending invitations only, without storing it', () => {
    const open = { status: 'open' as const, registrationClosesAt: future };
    expect(invitationDisplayStatus({ status: 'pending' }, open, NOW)).toBe('pending');
    for (const opp of [
      { status: 'filled' as const, registrationClosesAt: future },
      { status: 'cancelled' as const, registrationClosesAt: future },
      { status: 'open' as const, registrationClosesAt: past },
      null,
    ]) {
      expect(invitationDisplayStatus({ status: 'pending' }, opp, NOW)).toBe('unavailable');
    }
    // Answers stay as recorded even after the opportunity closes.
    expect(invitationDisplayStatus({ status: 'declined' }, null, NOW)).toBe('declined');
    expect(invitationDisplayStatus({ status: 'registered' }, null, NOW)).toBe('registered');
    expect(invitationDisplayStatus({ status: 'withdrawn' }, null, NOW)).toBe('withdrawn');
    expect(opportunityStillInvitable({ status: 'open', registrationClosesAt: 'not a timestamp' }, NOW)).toBe(false);
  });

  it('a pending invitation from a group that no longer sponsors the date is no longer available', () => {
    const open = { status: 'open' as const, registrationClosesAt: future, groupId: 'kitchen' };
    expect(invitationDisplayStatus({ status: 'pending', groupId: 'kitchen' }, open, NOW)).toBe('pending');
    expect(invitationDisplayStatus({ status: 'pending', groupId: 'kitchen' }, { ...open, groupId: 'activities' }, NOW)).toBe('unavailable');
    expect(invitationDisplayStatus({ status: 'pending', groupId: 'kitchen' }, { ...open, groupId: null }, NOW)).toBe('unavailable');
    // Answers are history and stay as recorded.
    expect(invitationDisplayStatus({ status: 'registered', groupId: 'kitchen' }, { ...open, groupId: 'activities' }, NOW)).toBe('registered');
    expect(invitationSponsorCurrent({ groupId: 'kitchen' }, open)).toBe(true);
    expect(invitationSponsorCurrent({ groupId: 'kitchen' }, { groupId: 'activities' })).toBe(false);
    expect(invitationSponsorCurrent({ groupId: 'kitchen' }, null)).toBe(false);
    expect(sponsorChangeInvitationsNote).toContain('Sign-ups are not affected');
  });

  it('labels an accepted invitation as an answer, not as a current sign-up', () => {
    expect(invitationStatusLabels.registered).toBe('Accepted');
    expect(Object.values(invitationStatusLabels)).not.toContain('Signed up');
    expect(invitationOutcomeNote).toContain('may cancel later');
    expect(myInvitationOutcomeNote).toContain('not whether you are signed up now');
  });

  it('uses one deterministic id per member and date', () => {
    expect(invitationIdFor('friday-2027-03-19', 'uid1')).toBe('friday-2027-03-19__uid1');
  });
});

describe('staffing stays apart from invitations', () => {
  it('never subtracts pending invitations from remaining places', () => {
    const rows = invitationStaffing(kitchen, [
      { status: 'pending', roleId: 'cook' },
      { status: 'pending', roleId: 'cook' },
      { status: 'pending', roleId: null },
      { status: 'declined', roleId: 'cook' },
      { status: 'registered', roleId: 'cook' },
    ]);
    expect(rows).toEqual([
      { label: 'Cook', needed: 2, confirmed: 1, pending: 2, remaining: 1 },
      { label: 'Server', needed: 1, confirmed: 1, pending: 0, remaining: 0 },
      { label: 'All roles', needed: 3, confirmed: 2, pending: 3, remaining: 1 },
    ]);
  });

  it('reports whether a suggested role is open, full or gone, and never picks another', () => {
    expect(suggestedRoleState(kitchen, 'cook')).toMatchObject({ kind: 'open', role: { id: 'cook' } });
    expect(suggestedRoleState(kitchen, 'server')).toMatchObject({ kind: 'full', role: { id: 'server' } });
    expect(suggestedRoleState(kitchen, 'dishwasher')).toEqual({ kind: 'removed' });
    expect(suggestedRoleState(kitchen, null)).toEqual({ kind: 'none' });
  });
});

describe('invitation note', () => {
  it('is optional, bounded and refuses election material', () => {
    expect(validateInvitationMessage('   ')).toEqual({ ok: true, value: null });
    expect(validateInvitationMessage('  Bring an apron. ')).toEqual({ ok: true, value: 'Bring an apron.' });
    expect(validateInvitationMessage('x'.repeat(INVITATION_LIMITS.message + 1)).ok).toBe(false);
    for (const text of ['Please vote for Sam', 'Help the campaign table', 'Election night dinner', 'Our candidate needs you']) {
      expect(validateInvitationMessage(text).ok).toBe(false);
    }
  });

  it('previews exactly what is sent and says nothing is held', () => {
    const text = invitationPreviewText({ title: 'Friday Kitchen', when: 'Fri, Mar 19', roleName: 'Cook', message: null, recipients: ['A', 'B'] });
    expect(text).toContain('Invite 2 members to “Friday Kitchen”?');
    expect(text).toContain('Suggested role: Cook');
    expect(text).toContain('does not sign anyone up or hold a place');
  });
});

describe('filters narrow an authorized page and never rank', () => {
  it('matches skill level, availability and commitment', () => {
    const base = { skill: 'cooking', minLevel: null, availability: [], commitments: [] } as const;
    expect(matchesDiscoveryFilters(row(), { ...base, availability: [], commitments: [] })).toBe(true);
    expect(matchesDiscoveryFilters(row(), { ...base, skill: 'baking', availability: [], commitments: [] })).toBe(false);
    expect(matchesDiscoveryFilters(row(), { ...base, minLevel: 'experienced', availability: [], commitments: [] })).toBe(false);
    expect(matchesDiscoveryFilters(row({ skills: { cooking: 'professional' } }), { ...base, minLevel: 'experienced', availability: [], commitments: [] })).toBe(true);
    expect(matchesDiscoveryFilters(row({ skills: { cooking: 'unstated' } }), { ...base, minLevel: 'learning', availability: [], commitments: [] })).toBe(false);
    expect(matchesDiscoveryFilters(row(), { ...base, availability: ['weekend-mornings'], commitments: [] })).toBe(false);
    expect(matchesDiscoveryFilters(row({ availability: ['flexible'] }), { ...base, availability: ['weekend-mornings'], commitments: [] })).toBe(true);
    expect(matchesDiscoveryFilters(row(), { ...base, availability: [], commitments: ['recurring'] })).toBe(false);
  });
});

describe('organizer search agreement on the skills form', () => {
  it('needs website contact while organizer search is on', () => {
    const input = {
      ...emptySkillsInput(),
      skills: { cooking: 'some' as const },
      contact: { website: false, email: false, phone: false, phoneNumber: null, preferredChannel: null },
      sharing: { lodge: true, community: false },
    };
    const refused = validateVolunteerSkills(input, { hasEmail: true });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.errors.map((error) => error.field)).toContain('skillShareWebsite');
    const off = validateVolunteerSkills({ ...input, sharing: { lodge: false, community: false } }, { hasEmail: true });
    expect(off.ok).toBe(true);
  });
});

describe('find volunteers access', () => {
  const grant = (capabilities: OrganizationGrantRecord['capabilities'], overrides: Partial<OrganizationGrantRecord> = {}) =>
    ({
      uid: 'u', groupId: 'local-kitchen', capabilities, status: 'active',
      expiresAt: { toMillis: () => NOW + 86_400_000 }, revokedAt: null, ...overrides,
    }) as unknown as OrganizationGrantRecord;

  it('is a separate capability: coordinator review and configuration do not include it', () => {
    expect(findVolunteersGroupIds([grant(['review-interest', 'read-group-config'])], NOW)).toEqual([]);
    expect(findVolunteersGroupIds([grant([FIND_VOLUNTEERS_CAPABILITY])], NOW)).toEqual(['local-kitchen']);
    expect(findVolunteersGroupIds([grant([FIND_VOLUNTEERS_CAPABILITY], { status: 'revoked' })], NOW)).toEqual([]);
    expect(findVolunteersGroupIds([grant([FIND_VOLUNTEERS_CAPABILITY], { expiresAt: { toMillis: () => NOW - 1 } } as never)], NOW)).toEqual([]);
  });

  it('is granted, renewed and removed alone, keeping other capabilities', () => {
    expect(planCoordinatorGrant(null, NOW, FIND_VOLUNTEERS_CAPABILITY)).toEqual({ kind: 'create', capabilities: ['find-volunteers'] });
    expect(planCoordinatorGrant(grant(['review-interest']), NOW, FIND_VOLUNTEERS_CAPABILITY)).toEqual({
      kind: 'add', capabilities: ['review-interest', 'find-volunteers'],
    });
    expect(planCoordinatorGrant(grant(['find-volunteers']), NOW, FIND_VOLUNTEERS_CAPABILITY)).toEqual({ kind: 'already' });
    expect(planCoordinatorRemoval(grant(['review-interest', 'find-volunteers']), NOW, FIND_VOLUNTEERS_CAPABILITY)).toEqual({
      kind: 'remove-capability', capabilities: ['review-interest'],
    });
    expect(planCoordinatorRemoval(grant(['find-volunteers']), NOW, FIND_VOLUNTEERS_CAPABILITY)).toEqual({ kind: 'revoke' });
    // The default is still coordinator review.
    expect(planCoordinatorGrant(null, NOW)).toEqual({ kind: 'create', capabilities: ['review-interest'] });
  });
});
