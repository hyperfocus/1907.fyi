import type { ContactVisibility, VolunteerKind, VolunteerStatus } from './schemas';
import type { OpportunityStatus } from './volunteers/types';

/**
 * Contracts for later interactive features. Nothing here is stored.
 * A future backend can implement these shapes without changing the pages
 * that already collect the same fields.
 */
export interface VolunteerRequest {
  title: string;
  description: string;
  kind: VolunteerKind;
  proposedDate: string;
  location?: string;
  organizerName: string;
  volunteersRequested: number;
  status: 'pending' | 'approved' | 'rejected';
}

export interface VolunteerSignup {
  opportunityId: string;
  displayName: string;
  status: 'requested' | 'cancelled';
}

export interface VolunteerHours {
  opportunityId: string;
  hours: number;
  recordedOn: string;
}

export interface ReminderPreference {
  opportunityId: string;
  leadHours: number;
}

export interface AttemptResult {
  recorded: false;
  commitment: false;
  message: string;
}

export function describeSignupAttempt(): AttemptResult {
  return {
    recorded: false,
    commitment: false,
    message: 'Nothing was recorded. This is not a volunteer commitment.',
  };
}

export function describeCancellationAttempt(): AttemptResult {
  return {
    recorded: false,
    commitment: false,
    message: 'Nothing was cancelled. This is not a volunteer commitment.',
  };
}

export function describeRequestAttempt(): AttemptResult {
  return {
    recorded: false,
    commitment: false,
    message: 'Nothing was submitted. A moderator would have to approve a real request before it could appear on the calendar. That step is not available.',
  };
}

export function publicContact(visibility: ContactVisibility, label?: string): string | null {
  if (visibility !== 'public' || !label) return null;
  return label;
}

export function capacitySummary(requested: number, confirmed: number, demonstration: boolean): string {
  const count = `${confirmed} of ${requested} requested volunteers are confirmed.`;
  if (!demonstration) return count;
  return `${count} In a demonstration, that confirmed number is not a commitment, and there is no roster.`;
}

/** Short “places left” label for live opportunities. Never negative. */
export function remainingLabel(requested: number, confirmed: number): string {
  const left = Math.max(0, requested - confirmed);
  if (left === 0) return 'No places left';
  return left === 1 ? '1 place left' : `${left} places left`;
}

/** “confirmed of requested” line used on cards and the calendar. */
export function confirmedOfRequested(requested: number, confirmed: number): string {
  return `${confirmed} of ${requested} confirmed`;
}

export function statusNote(status: VolunteerStatus | OpportunityStatus, demonstration: boolean): string {
  if (status === 'draft') return 'Draft. This opportunity is not visible to the public.';
  if (status === 'archived') return 'Archived. This opportunity is no longer listed.';
  if (status === 'cancelled') {
    return demonstration
      ? 'This demonstration is cancelled. No commitment was recorded.'
      : 'This opportunity is cancelled.';
  }
  if (status === 'filled') return 'The requested number of volunteers is confirmed.';
  if (status === 'completed') return 'This opportunity is finished.';
  return demonstration
    ? 'Open demonstration. Signing up on this page does not reserve a place.'
    : 'Open. Places are still available.';
}
