/**
 * Public contact labels must never include personal phone numbers or email addresses.
 * Organizer-only contact belongs on volunteerOpportunityPrivate, not the public document.
 */
export function containsPersonalContact(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.includes('@')) return true;
  // Digits with separators that look like a phone number (7+ digits total).
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 7 && /\d/.test(trimmed) && /[\d+().\s-]{7,}/.test(trimmed)) {
    return true;
  }
  return false;
}

export function publicContactLabelForVisibility(
  visibility: 'none' | 'public' | 'organizers-only',
  label: string | null | undefined,
): string | null {
  if (visibility !== 'public') return null;
  const trimmed = label?.trim() || null;
  return trimmed;
}

export function organizerContactLabelForVisibility(
  visibility: 'none' | 'public' | 'organizers-only',
  label: string | null | undefined,
): string | null {
  if (visibility !== 'organizers-only') return null;
  const trimmed = label?.trim() || null;
  return trimmed;
}
