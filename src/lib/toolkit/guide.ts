/**
 * The ten steps of the Committee Startup Guide, for its step navigation. Each `slug` is the id Astro builds
 * from the step heading in src/content/articles/committee-startup-guide.md, so keep both in step.
 */
import { toolkitHrefs } from './templates';

export interface StartupStep {
  number: number;
  /** Short name for navigation. */
  label: string;
  slug: string;
  /** Template slugs that help with this step, in the order the step uses them. */
  templates: string[];
}

export const startupSteps: StartupStep[] = [
  { number: 1, label: 'Understand the committee’s purpose', slug: '1-understand-the-purpose-and-responsibilities', templates: ['committee-charter'] },
  { number: 2, label: 'Get direction from lodge leadership', slug: '2-get-direction-from-lodge-leadership', templates: ['committee-charter'] },
  { number: 3, label: 'Confirm scope and authority', slug: '3-confirm-scope-and-authority', templates: ['committee-charter'] },
  { number: 4, label: 'Recruit members', slug: '4-recruit-members-and-identify-skills', templates: ['startup-checklist'] },
  { number: 5, label: 'Set objectives', slug: '5-set-objectives-and-priorities', templates: ['annual-operating-plan'] },
  { number: 6, label: 'Hold the first meeting', slug: '6-hold-the-first-meeting', templates: ['initial-meeting-agenda', 'meeting-notes', 'action-item-register'] },
  { number: 7, label: 'Write an initial operating plan', slug: '7-write-an-initial-operating-plan', templates: ['annual-operating-plan'] },
  { number: 8, label: 'Get the approvals you need', slug: '8-get-the-approvals-you-need', templates: ['project-proposal', 'written-new-business'] },
  { number: 9, label: 'Set meetings and reporting', slug: '9-set-the-meeting-and-reporting-schedule', templates: ['recurring-meeting-agenda', 'monthly-committee-report'] },
  { number: 10, label: 'Measure progress', slug: '10-measure-progress', templates: ['action-item-register', 'leadership-handoff'] },
];

export function stepHref(slug: string): string {
  return `${toolkitHrefs.guide}#${slug}`;
}
