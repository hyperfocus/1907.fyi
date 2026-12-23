/**
 * Leadership directory: stable seats, the private draft and public projection shapes, field rules and
 * portrait geometry. Pure and shared by the public page, the administrator screen, the adapter and the
 * tests; `firestore.rules` and `storage.rules` enforce the same limits.
 *
 * A directory entry is editorial presentation only. It never appoints anyone, never verifies Moose
 * membership and is never linked to a website account.
 */

export const leaderSlots = [
  'president',
  'vice-president',
  'administrator',
  'treasurer',
  'chaplain',
  'junior-past-president',
  'trustee-a',
  'trustee-b',
  'trustee-c',
  'social-quarters-manager',
] as const;
export type LeaderSlot = (typeof leaderSlots)[number];

export function isLeaderSlot(value: unknown): value is LeaderSlot {
  return typeof value === 'string' && (leaderSlots as readonly string[]).includes(value);
}

/** Person-specific biography, shown apart from the role's responsibilities. */
export const leaderBioFields = ['service', 'recognition', 'professional', 'community', 'civic'] as const;
export type LeaderBioField = (typeof leaderBioFields)[number];

export const leaderBioLabels: Record<LeaderBioField, string> = {
  service: 'Lodge service',
  recognition: 'Lodge recognition',
  professional: 'Professional background',
  community: 'Community involvement',
  civic: 'Civic service',
};

export const LEADER_LIMITS = { displayName: 80, bio: 500, alt: 200 } as const;

export type LeaderBio = Record<LeaderBioField, string | null>;

export const portraitFormats = ['webp', 'jpeg'] as const;
export type PortraitFormat = (typeof portraitFormats)[number];

/** Portrait limits. Uploads are decoded and redrawn in the browser; only the redrawn file is stored. */
export const PORTRAIT = {
  acceptedTypes: ['image/jpeg', 'image/png', 'image/webp'] as const,
  maxUploadBytes: 15 * 1024 * 1024,
  minSide: 240,
  maxSide: 8000,
  maxPixels: 40_000_000,
  width: 480,
  height: 600,
  /** Matches storage.rules. */
  maxStoredBytes: 1024 * 1024,
} as const;

export const PORTRAIT_ID_PATTERN = /^[A-Za-z0-9]{12,40}$/;
export const PERSON_REF_PATTERN = /^p_[A-Za-z0-9]{8,40}$/;

/** `organizationPublicLeaders/{slot}`: everything a visitor may read, and nothing else. */
export interface PublicLeaderRecord extends LeaderBio {
  slot: LeaderSlot;
  displayName: string;
  portraitPath: string | null;
  portraitAlt: string | null;
}

/** `organizationLeaders/{slot}`: the administrator's private draft. */
export interface LeaderDraftRecord extends LeaderBio {
  slot: LeaderSlot;
  /** Opaque and new for each person; replacing the person issues a new one. Never an account. */
  personRef: string;
  displayName: string;
  portraitId: string | null;
  portraitFormat: PortraitFormat | null;
  portraitAlt: string | null;
  /** The administrator confirmed permission to display this portrait. */
  portraitPermission: boolean;
  /** The version last published, or null when nothing is published. */
  publishedVersion: number | null;
  version: number;
  lastAuditId: string;
  updatedAt: unknown;
}

export type LeaderPublicationState = 'unpublished' | 'published' | 'changes-pending';

export function leaderPublicationState(draft: Pick<LeaderDraftRecord, 'version' | 'publishedVersion'>): LeaderPublicationState {
  if (draft.publishedVersion == null) return 'unpublished';
  return draft.publishedVersion === draft.version ? 'published' : 'changes-pending';
}

export const leaderPublicationLabels: Record<LeaderPublicationState, string> = {
  unpublished: 'Not published',
  published: 'Published',
  'changes-pending': 'Changes not published',
};

function portraitExtension(format: PortraitFormat): string {
  return format === 'webp' ? 'webp' : 'jpg';
}

export function portraitContentType(format: PortraitFormat): string {
  return format === 'webp' ? 'image/webp' : 'image/jpeg';
}

/** Private upload, readable only by administrators. */
export function stagingPortraitPath(slot: LeaderSlot, personRef: string, portraitId: string, format: PortraitFormat): string {
  return `leadershipPortraits/staging/${slot}/${personRef}/${portraitId}.${portraitExtension(format)}`;
}

/** Public derivative, readable by anyone only while the published record names it. */
export function publicPortraitPath(slot: LeaderSlot, personRef: string, portraitId: string, format: PortraitFormat): string {
  return `leadershipPortraits/public/${slot}/${personRef}/${portraitId}.${portraitExtension(format)}`;
}

/** Download URL without a token: Storage rules decide every read. */
export function portraitUrl(bucket: string, path: string, emulatorOrigin: string | null = null): string {
  const origin = emulatorOrigin ?? 'https://firebasestorage.googleapis.com';
  return `${origin}/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(path)}?alt=media`;
}

/** The public record a draft publishes. Only the current person's current portrait can appear. */
export function projectPublicLeader(draft: LeaderDraftRecord): PublicLeaderRecord {
  const hasPortrait = draft.portraitId != null && draft.portraitFormat != null;
  return {
    slot: draft.slot,
    displayName: draft.displayName,
    service: draft.service,
    recognition: draft.recognition,
    professional: draft.professional,
    community: draft.community,
    civic: draft.civic,
    portraitPath: hasPortrait ? publicPortraitPath(draft.slot, draft.personRef, draft.portraitId!, draft.portraitFormat!) : null,
    portraitAlt: hasPortrait ? draft.portraitAlt : null,
  };
}

export function emptyBio(): LeaderBio {
  return { service: null, recognition: null, professional: null, community: null, civic: null };
}

export function hasBio(bio: LeaderBio): boolean {
  return leaderBioFields.some((field) => Boolean(bio[field]));
}

export function defaultPortraitAlt(displayName: string, roleTitle: string): string {
  return `Portrait of ${displayName}, ${roleTitle}`;
}

// ---------------------------------------------------------------------------------------------
// Field validation

export interface LeaderTextInput {
  displayName: string;
  bio: Partial<Record<LeaderBioField, string | null | undefined>>;
}

const CONTROL_CHARS = { test: (text: string) => [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f) };
const NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;
const CONTACT_PATTERNS = [
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /\bhttps?:\/\//i,
  /\bwww\./i,
  /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/,
  /<[^>]*>/,
];

function clean(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed : null;
}

export function containsContactDetails(text: string): boolean {
  return CONTACT_PATTERNS.some((pattern) => pattern.test(text));
}

export interface LeaderTextResult {
  displayName: string;
  bio: LeaderBio;
}

/** Normalizes and checks a name and biography. Returns field errors keyed by field name. */
export function validateLeaderText(input: LeaderTextInput): { value: LeaderTextResult | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const displayName = clean(input.displayName) ?? '';
  if (!displayName) errors.displayName = 'Enter the name to display.';
  else if (displayName.length > LEADER_LIMITS.displayName) errors.displayName = `Use ${LEADER_LIMITS.displayName} characters or fewer.`;
  else if (!NAME_PATTERN.test(displayName)) errors.displayName = 'Use letters, spaces, periods, apostrophes and hyphens only.';

  const bio = emptyBio();
  for (const field of leaderBioFields) {
    const value = clean(input.bio[field]);
    if (value == null) continue;
    if (value.length > LEADER_LIMITS.bio) errors[field] = `Use ${LEADER_LIMITS.bio} characters or fewer.`;
    else if (CONTROL_CHARS.test(value)) errors[field] = 'Remove unsupported characters.';
    else if (containsContactDetails(value)) errors[field] = 'Leave out contact details, links and markup.';
    bio[field] = value;
  }
  return Object.keys(errors).length ? { value: null, errors } : { value: { displayName, bio }, errors };
}

export function validatePortraitAlt(value: string | null | undefined): { value: string | null; error: string | null } {
  const alt = clean(value);
  if (!alt) return { value: null, error: 'Describe the photo for people who cannot see it.' };
  if (alt.length > LEADER_LIMITS.alt) return { value: null, error: `Use ${LEADER_LIMITS.alt} characters or fewer.` };
  if (containsContactDetails(alt) || CONTROL_CHARS.test(alt)) return { value: null, error: 'Leave out contact details, links and markup.' };
  return { value: alt, error: null };
}

// ---------------------------------------------------------------------------------------------
// Portrait bytes and geometry

export type AcceptedImageType = (typeof PORTRAIT.acceptedTypes)[number];

/** Identifies JPEG, PNG or WebP from the file's first bytes. SVG, GIF, HEIC and anything else is null. */
export function sniffImageType(bytes: Uint8Array): AcceptedImageType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value)
  ) {
    return 'image/png';
  }
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export type PortraitCheck = { ok: true } | { ok: false; message: string };

export function checkPortraitFile(file: { size: number; type: string }, sniffed: AcceptedImageType | null): PortraitCheck {
  if (file.size === 0) return { ok: false, message: 'That file is empty.' };
  if (file.size > PORTRAIT.maxUploadBytes) return { ok: false, message: 'Choose a photo smaller than 15 MB.' };
  if (!sniffed) return { ok: false, message: 'Choose a JPEG, PNG or WebP photo. Other file types, including SVG, are not accepted.' };
  return { ok: true };
}

export function checkPortraitDimensions(width: number, height: number): PortraitCheck {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ok: false, message: 'That photo could not be read.' };
  }
  if (Math.min(width, height) < PORTRAIT.minSide) {
    return { ok: false, message: `Choose a photo at least ${PORTRAIT.minSide} pixels on its shorter side.` };
  }
  if (Math.max(width, height) > PORTRAIT.maxSide || width * height > PORTRAIT.maxPixels) {
    return { ok: false, message: 'That photo is too large to process. Choose one under 8000 pixels on each side.' };
  }
  return { ok: true };
}

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * The 4:5 source rectangle for a portrait. `focusX`/`focusY` (0–1) place the centre of attention;
 * `zoom` (1–3) narrows the crop. The rectangle always stays inside the image.
 */
export function portraitCrop(width: number, height: number, focusX = 0.5, focusY = 0.4, zoom = 1): CropRect {
  const aspect = PORTRAIT.width / PORTRAIT.height;
  const z = Math.min(3, Math.max(1, zoom));
  let sw = Math.min(width, height * aspect);
  let sh = sw / aspect;
  sw /= z;
  sh /= z;
  const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), Math.max(0, max));
  const fx = Math.min(1, Math.max(0, focusX));
  const fy = Math.min(1, Math.max(0, focusY));
  const sx = clamp(fx * width - sw / 2, width - sw);
  const sy = clamp(fy * height - sh / 2, height - sh);
  return { sx: Math.round(sx), sy: Math.round(sy), sw: Math.round(sw), sh: Math.round(sh) };
}

export function newPortraitId(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => (byte % 36).toString(36)).join('');
}
