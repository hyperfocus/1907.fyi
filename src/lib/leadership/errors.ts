import { humanizeError } from '../ui/errors';

/**
 * Leadership portrait storage steps. Each Cloud Storage call is wrapped so the administrator screen
 * can say which step failed, quote the Firebase error code and suggest what to do.
 */
export type PortraitStep = 'staging-upload' | 'staging-read' | 'public-upload' | 'preview';

const stepLabels: Record<PortraitStep, string> = {
  'staging-upload': 'The photo could not be uploaded',
  'staging-read': 'Publishing stopped because the saved photo could not be read from storage',
  'public-upload': 'Publishing stopped because the photo could not be copied to the public page',
  preview: 'The saved photo could not be loaded for the preview',
};

export class LeaderPortraitTransferError extends Error {
  readonly code = 'leader-portrait-transfer';
  readonly step: PortraitStep;
  readonly storageCode: string | null;
  override readonly cause: unknown;

  constructor(step: PortraitStep, cause: unknown) {
    const storageCode = firebaseCode(cause);
    super(`${stepLabels[step]}${storageCode ? ` (${storageCode})` : ''}.`);
    this.name = 'LeaderPortraitTransferError';
    this.step = step;
    this.storageCode = storageCode;
    this.cause = cause;
  }
}

export function isLeaderPortraitTransferError(error: unknown): error is LeaderPortraitTransferError {
  return error instanceof LeaderPortraitTransferError;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function firebaseCode(error: unknown): string | null {
  return isObject(error) && typeof error.code === 'string' ? error.code : null;
}

/** Runs one storage step and labels any failure with it. */
export async function portraitStep<T>(step: PortraitStep, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new LeaderPortraitTransferError(step, error);
  }
}

/**
 * The browser reports a response it refused to read, such as one from a bucket without a CORS policy,
 * as a network failure; the SDK retries until its time limit and then reports one of these codes.
 */
const blockedCodes = new Set(['storage/retry-limit-exceeded', 'storage/unknown']);

function nextStep(error: LeaderPortraitTransferError): string {
  const code = error.storageCode;
  const nothingPublished = error.step === 'staging-read' || error.step === 'public-upload';
  const kept = nothingPublished ? ' Nothing was published; the public page is unchanged.' : '';
  if (code && blockedCodes.has(code)) {
    return `${kept} The browser could not complete the Cloud Storage request. Check your connection and try again. If it keeps failing, the Storage bucket may not allow this website to read photos (its CORS policy); see “Portrait storage” in docs/DEPLOYMENT.md.`;
  }
  if (code === 'storage/unauthorized' || code === 'storage/unauthenticated') {
    return `${kept} Cloud Storage refused the request. Reload the page and sign in again; if this entry changed or your administrator access ended, the latest state will show.`;
  }
  if (code === 'storage/object-not-found') {
    return `${kept} The saved photo is missing. Choose the photo again, then publish.`;
  }
  if (code === 'storage/quota-exceeded') {
    return `${kept} The storage quota is used up. Ask the site maintainer to check the Firebase project.`;
  }
  if (code === 'storage/canceled') return `${kept} The request was cancelled.`;
  return `${kept} Try again.`;
}

/** Text for an error shown beside a leadership control. */
export function leadershipErrorMessage(error: unknown): string {
  if (isLeaderPortraitTransferError(error)) return `${error.message}${nextStep(error)}`;
  return humanizeError(error);
}
