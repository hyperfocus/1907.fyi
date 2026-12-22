import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SKILLS_CONSENT_VERSION,
  SKILLS_LIMITS,
  TAXONOMY_ID_PATTERN,
  availabilityOptions,
  categoryById,
  commitmentOptions,
  emptySkillsInput,
  skillById,
  skillCategories,
  skillLevels,
  skillsFieldMap,
  sensitiveNumbersNotice,
  skillsPrivacyPoints,
  validateVolunteerSkills,
  type VolunteerSkillsInput,
} from '../src/lib/volunteers/skills';
import { labelForField } from '../src/lib/ui/errors';
import { SKILLS_PROFILE_ID_PATTERN, needsFreshConsent, newSkillsProfileId } from '../src/lib/firebase/volunteer-skills-store';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'latin1');

function input(overrides: Partial<VolunteerSkillsInput> = {}): VolunteerSkillsInput {
  return { ...emptySkillsInput(), skills: { carpentry: 'experienced' }, ...overrides };
}

describe('volunteer skills taxonomy', () => {
  it('has the six categories with unique, rule-compatible ids', () => {
    expect(skillCategories.map((category) => category.id)).toEqual([
      'kitchen', 'building', 'technology', 'events', 'administrative', 'community',
    ]);
    const ids = skillCategories.flatMap((category) => [category.id, ...category.skills.map((skill) => skill.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(TAXONOMY_ID_PATTERN);
    expect(skillCategories.flatMap((category) => category.skills).length).toBeLessThanOrEqual(SKILLS_LIMITS.skills);
    expect(skillCategories.length).toBeLessThanOrEqual(SKILLS_LIMITS.activities);
  });

  it('includes the listed skills and marks regulated work', () => {
    for (const id of ['cooking', 'carpentry', 'general-repairs', 'computer-support', 'event-setup', 'bookkeeping', 'donation-collection']) {
      expect(skillById(id)).not.toBeNull();
    }
    expect(skillById('electrical')?.regulated).toBe(true);
    expect(skillById('transportation')?.regulated).toBe(true);
    expect(skillById('cooking')?.regulated).toBeFalsy();
    expect(categoryById('kitchen')?.label).toBe('Kitchen and food service');
    expect(skillById('retired-skill')).toBeNull();
  });

  it('keeps the choice lists and consent version in step with the Firestore rules', () => {
    for (const value of [...skillLevels, ...commitmentOptions, ...availabilityOptions]) expect(rules).toContain(`'${value}'`);
    expect(rules).toContain(`return '${SKILLS_CONSENT_VERSION}';`);
    expect(rules).toContain(`'^[a-z][a-z0-9-]{1,39}(,[a-z][a-z0-9-]{1,39})*$'`);
  });

  it('labels every validation field and explains privacy before consent', () => {
    for (const field of Object.keys(skillsFieldMap)) expect(labelForField(field)).not.toBe(field);
    expect(skillsPrivacyPoints.map((point) => point.heading)).toEqual([
      'What is collected', 'Why', 'Who can see it', 'How it is used', 'Pausing and withdrawing',
    ]);
    expect(needsFreshConsent(null)).toBe(true);
  });
});

describe('validateVolunteerSkills', () => {
  it('accepts a basic profile and trims text', () => {
    const result = validateVolunteerSkills(input({ experience: '  Ten years.  ', otherSkills: '   ' }), { hasEmail: true });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.experience).toBe('Ten years.');
      expect(result.value.otherSkills).toBeNull();
    }
  });

  it('requires a skill or other skills', () => {
    const none = validateVolunteerSkills(input({ skills: {} }), { hasEmail: true });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.errors.map((error) => error.field)).toEqual(['skillChoices']);
    expect(validateVolunteerSkills(input({ skills: {}, otherSkills: 'Welding' }), { hasEmail: true }).ok).toBe(true);
  });

  it('drops ids outside the taxonomy and unknown levels', () => {
    const result = validateVolunteerSkills(
      input({ skills: { carpentry: 'expert' as never, 'not-a-skill': 'some' }, activities: ['kitchen', 'nowhere', 'kitchen'] }),
      { hasEmail: true },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.skills).toEqual({ carpentry: 'unstated' });
      expect(result.value.activities).toEqual(['kitchen']);
    }
  });

  it('enforces lengths and refuses license or ID numbers', () => {
    const long = validateVolunteerSkills(input({ experience: 'x'.repeat(SKILLS_LIMITS.experience + 1) }), { hasEmail: true });
    expect(long.ok).toBe(false);
    const numbered = validateVolunteerSkills(input({ qualifications: 'Electrician license 4471234' }), { hasEmail: true });
    expect(numbered.ok).toBe(false);
    if (!numbered.ok) expect(numbered.errors[0]).toMatchObject({ field: 'skillQualifications' });
    // A limited safeguard: ordinary numbers in descriptions are accepted.
    const ordinary = validateVolunteerSkills(
      input({ experience: 'Cooked for 250 guests; raised $100,000 from 2019-2023.', qualifications: '30-hour OSHA course (2024)' }),
      { hasEmail: true },
    );
    expect(ordinary.ok).toBe(true);
  });

  it('asks members not to enter ID numbers without claiming every one is caught', () => {
    expect(sensitiveNumbersNotice).toContain('Do not enter license, certificate, Social Security');
    expect(sensitiveNumbersNotice).toContain('cannot recognize every one');
    expect(skillsPrivacyPoints.map((point) => point.text).join(' ')).toContain('catches some, not all');
  });

  it('creates profile ids in the format the rules require', () => {
    const ids = new Set(Array.from({ length: 20 }, () => newSkillsProfileId()));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id).toMatch(SKILLS_PROFILE_ID_PATTERN);
    expect(rules).toContain(`value.matches('${SKILLS_PROFILE_ID_PATTERN.source}')`);
  });

  it('checks contact choices', () => {
    const contact = (value: Partial<VolunteerSkillsInput['contact']>) =>
      input({ contact: { ...emptySkillsInput().contact, ...value } });
    const noEmail = validateVolunteerSkills(contact({ email: true }), { hasEmail: false });
    expect(!noEmail.ok && noEmail.errors[0]?.field).toBe('skillEmail');
    const noPhone = validateVolunteerSkills(contact({ phone: true, phoneNumber: '' }), { hasEmail: true });
    expect(!noPhone.ok && noPhone.errors[0]?.field).toBe('skillPhone');
    const badPhone = validateVolunteerSkills(contact({ phone: true, phoneNumber: '12-34' }), { hasEmail: true });
    expect(badPhone.ok).toBe(false);
    const preferred = validateVolunteerSkills(contact({ website: true, preferredChannel: 'email' }), { hasEmail: true });
    expect(!preferred.ok && preferred.errors[0]?.field).toBe('skillPreferredChannel');
    const phoneOk = validateVolunteerSkills(contact({ phone: true, phoneNumber: ' (360) 555-0142 ', preferredChannel: 'phone' }), { hasEmail: true });
    expect(phoneOk.ok && phoneOk.value.contact.phoneNumber).toBe('(360) 555-0142');
    const dropped = validateVolunteerSkills(contact({ phone: false, phoneNumber: '360-555-0142' }), { hasEmail: true });
    expect(dropped.ok && dropped.value.contact.phoneNumber).toBeNull();
  });
});
