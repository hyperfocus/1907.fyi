import { describe, expect, it } from 'vitest';
import { planValidation } from '../scripts/validation-plan.mjs';

const suites = (files: string[]) => planValidation({ files }).suites;

describe('validation plan', () => {
  it('always keeps the static job and skips suites no changed path can reach', () => {
    const plan = planValidation({ files: ['docs/DEPLOYMENT.md', 'README.md'] });
    expect(plan.full).toBe(false);
    expect(plan.suites).toEqual({ notifications: false, mcp: false, rules: false, browser: false });
  });

  it('runs the browser suite for editorial and frontend changes', () => {
    expect(suites(['src/content/articles/how-to-use-this-site.md'])).toMatchObject({ browser: true, rules: false });
    expect(suites(['src/components/InstallBanner.astro', 'src/scripts/install-banner.ts'])).toMatchObject({
      browser: true,
      rules: false,
      mcp: false,
    });
  });

  it('runs calendar, volunteer, notification and MCP suites for those changes', () => {
    expect(suites(['src/lib/events/validate.ts'])).toMatchObject({ browser: true, rules: true, mcp: true });
    expect(suites(['src/lib/volunteers/schedule.ts'])).toMatchObject({ browser: true, rules: true });
    expect(suites(['services/notifications/src/processor.ts'])).toMatchObject({ notifications: true, rules: true });
    expect(suites(['services/mcp/src/resource/calendar.ts'])).toMatchObject({ mcp: true, rules: true });
  });

  it.each([
    ['firestore.rules'],
    ['src/lib/firebase/session.ts'],
    ['src/pages/admin/calendar/index.astro'],
    ['src/pages/account/index.astro'],
    ['package-lock.json'],
    ['.github/workflows/verify.yml'],
    ['scripts/release-provenance.mjs'],
    ['unknown/tool.bin'],
  ])('requires full regression for %s', (file) => {
    const plan = planValidation({ files: [file, 'docs/README-note.md'] });
    expect(plan.full).toBe(true);
    expect(plan.suites).toEqual({ notifications: true, mcp: true, rules: true, browser: true });
  });

  it('requires full regression when the change list is missing or empty, or a full run is requested', () => {
    expect(planValidation({ files: null }).full).toBe(true);
    expect(planValidation({ files: [] }).full).toBe(true);
    expect(planValidation({ files: ['docs/a.md'], forceFull: true, forceReason: 'scheduled' }).suites.browser).toBe(true);
  });

  it('unions suites when a change touches more than one area', () => {
    expect(suites(['src/content/events/example.md', 'services/mcp/src/index.ts'])).toEqual({
      notifications: false,
      mcp: true,
      rules: true,
      browser: true,
    });
  });
});
