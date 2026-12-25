#!/usr/bin/env node
/**
 * Chooses which verification suites a change needs.
 *
 * Always required, whatever changed: type check, lint, unit tests, the change-classification tests themselves,
 * both production builds, the deploy build, link and header checks, and the provenance record. Those live in the
 * static job, which also produces the artifact promotion later deploys.
 *
 * Skippable, only when every changed path is understood and none of them can reach the suite:
 *   notifications  notification processor tests and its container build
 *   mcp            MCP type check, unit tests and container build
 *   rules          Firestore/Auth/Storage emulator rules tests and the MCP end-to-end tests
 *   browser        Playwright suite (the long pole)
 *
 * Full regression is required when any path is security-sensitive, touches authentication or authorization,
 * changes shared dependencies or CI/CD, when the changed paths cannot be listed, or when the caller asks
 * for a full run (schedule, manual dispatch, rebuild recovery). An unknown path is never treated as safe.
 *
 * Environment: VALIDATION_FORCE_FULL, VALIDATION_BASE, GITHUB_EVENT_NAME, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SUITES = ['notifications', 'mcp', 'rules', 'browser'];

const FULL_PREFIXES = [
  '.github/',
  'scripts/',
  'src/lib/access',
  'src/lib/firebase/',
  'src/lib/mcp/',
  'src/pages/account/',
  'src/pages/admin/',
  'src/scripts/account',
  'src/scripts/admin',
  'functions/',
];

const FULL_FILES = new Set([
  'package.json',
  'package-lock.json',
  'astro.config.mjs',
  'astro.config.ts',
  'tsconfig.json',
  'vitest.config.ts',
  'vitest.rules.config.ts',
  'playwright.config.ts',
  'eslint.config.js',
  'eslint.config.mjs',
  'firebase.json',
  '.firebaserc',
  'firestore.rules',
  'firestore.indexes.json',
  'storage.rules',
  'services/notifications/package.json',
  'services/notifications/package-lock.json',
  'services/mcp/package.json',
  'services/mcp/package-lock.json',
]);

/** Paths whose effect is confined to the listed suites. A path may match more than one rule; suites are unioned. */
const RULES = [
  { match: (path) => path.startsWith('docs/') || /^(README|CONTRIBUTING|ROADMAP|AGENTS|CHANGELOG)\.md$/.test(path) || path === 'LICENSE', suites: [], reason: 'documentation only' },
  { match: (path) => path.startsWith('src/content/') || path.startsWith('content-templates/'), suites: ['browser'], reason: 'editorial content is rendered by the site' },
  { match: (path) => path.startsWith('public/') || path.startsWith('src/styles/') || path.startsWith('src/components/') || path.startsWith('src/layouts/') || path.startsWith('src/pages/') || path.startsWith('src/scripts/'), suites: ['browser'], reason: 'frontend' },
  { match: (path) => path.startsWith('src/lib/events/') || path.startsWith('src/lib/calendar') || path.includes('/calendar'), suites: ['browser', 'rules', 'mcp'], reason: 'calendar' },
  { match: (path) => path.startsWith('src/lib/volunteers/') || path.startsWith('src/lib/coordination') || path.includes('volunteer'), suites: ['browser', 'rules'], reason: 'volunteer' },
  { match: (path) => path.startsWith('src/lib/notifications/') || path.startsWith('services/notifications/') || path.includes('notification'), suites: ['notifications', 'rules', 'browser'], reason: 'notifications' },
  { match: (path) => path.startsWith('services/mcp/') || path.startsWith('src/lib/mcp'), suites: ['mcp', 'rules'], reason: 'MCP' },
  { match: (path) => path.startsWith('src/lib/'), suites: ['browser', 'rules', 'mcp'], reason: 'shared application library' },
  { match: (path) => path.startsWith('tests/browser/'), suites: ['browser'], reason: 'browser tests' },
  { match: (path) => path.startsWith('tests/rules/') || path === 'tests/firestore.rules.test.ts', suites: ['rules'], reason: 'rules tests' },
  { match: (path) => path.startsWith('tests/'), suites: [], reason: 'unit tests run in the always-on static job' },
];

function fullReason(path) {
  if (FULL_FILES.has(path)) return `${path} is a shared dependency, security boundary or CI input`;
  const prefix = FULL_PREFIXES.find((item) => path.startsWith(item) || path === item.slice(0, -1));
  if (prefix) return `${path} is security-sensitive, authentication, authorization or CI/CD`;
  if (path.startsWith('services/') && path.endsWith('Dockerfile')) return `${path} changes a production container`;
  return null;
}

function classifyPath(path) {
  const forced = fullReason(path);
  if (forced) return { path, full: true, suites: [...SUITES], reason: forced };
  const hits = RULES.filter((rule) => rule.match(path));
  if (hits.length === 0) return { path, full: true, suites: [...SUITES], reason: `${path} is not a classified path; its impact cannot be determined` };
  const suites = [...new Set(hits.flatMap((rule) => rule.suites))];
  return { path, full: false, suites, reason: hits.map((rule) => rule.reason).join('; ') };
}

/**
 * @param {{ files: string[] | null, forceFull?: boolean, forceReason?: string }} input
 */
export function planValidation({ files, forceFull = false, forceReason = '' }) {
  const all = Object.fromEntries(SUITES.map((suite) => [suite, true]));
  if (forceFull) {
    return { full: true, suites: all, reasons: [forceReason || 'full validation was requested'], files: files ?? [] };
  }
  if (!Array.isArray(files)) {
    return { full: true, suites: all, reasons: ['changed files could not be listed; running full regression'], files: [] };
  }
  if (files.length === 0) {
    return { full: true, suites: all, reasons: ['no changed files were found; running full regression'], files: [] };
  }
  const classified = files.map(classifyPath);
  const forced = classified.filter((item) => item.full);
  if (forced.length > 0) {
    return {
      full: true,
      suites: all,
      reasons: forced.map((item) => item.reason),
      files: classified,
    };
  }
  const suites = Object.fromEntries(SUITES.map((suite) => [suite, classified.some((item) => item.suites.includes(suite))]));
  return { full: false, suites, reasons: classified.map((item) => `${item.path}: ${item.reason}`), files: classified };
}

function changedFiles(base) {
  if (!base) return null;
  try {
    const out = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' });
    return out.split('\n').map((line) => line.trim()).filter(Boolean);
  } catch {
    try {
      const out = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' });
      return out.split('\n').map((line) => line.trim()).filter(Boolean);
    } catch {
      return null;
    }
  }
}

function writeSummary(plan) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const rows = SUITES.map((suite) => {
    const run = plan.suites[suite];
    return `| ${suite} | ${run ? 'will run' : 'skipped'} | ${run ? (plan.full ? 'full regression' : 'a changed path can affect this suite') : 'no changed path can affect this suite'} |`;
  });
  const body = [
    '### Validation plan',
    '',
    plan.full ? '**Full regression.**' : '**Selected suites.**',
    '',
    '| Suite | Decision | Why |',
    '| --- | --- | --- |',
    '| static (check, lint, unit tests, builds, links, provenance) | will run | required for every verification |',
    ...rows,
    '',
    'Reasons:',
    '',
    ...plan.reasons.map((reason) => `- ${reason}`),
    '',
  ].join('\n');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
}

function main() {
  const forceFull = process.env.VALIDATION_FORCE_FULL === 'true';
  const files = changedFiles(process.env.VALIDATION_BASE || '');
  const plan = planValidation({
    files,
    forceFull,
    forceReason: process.env.VALIDATION_FORCE_REASON || '',
  });
  console.log(JSON.stringify({ full: plan.full, suites: plan.suites, reasons: plan.reasons }, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    const lines = [
      `full=${plan.full}`,
      ...SUITES.map((suite) => `${suite}=${plan.suites[suite]}`),
    ];
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  }
  writeSummary(plan);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
