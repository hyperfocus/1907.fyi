import { FIREBASE_USE_EMULATORS } from '../firebase/config';

/**
 * Where /learn/leadership-directory/ gets its officeholders.
 *
 * - `live` (released): the page renders role text only and fills names, biographies and portraits
 *   from the published `organizationPublicLeaders` records, so no name is in the HTML or the search
 *   index.
 * - `static`: names and biographies from src/content/organization/leadership-roster.yaml, rendered
 *   into the page without portraits. That roster is retired and empty; rolling back needs a reviewed
 *   roster restored there in the same pull request (docs/ORGANIZATION.md#leadership-directory).
 *
 * Emulator builds always use the live directory so browser tests exercise it.
 */
export type LeadershipRosterSource = 'static' | 'live';

export const LEADERSHIP_ROSTER_RELEASE: LeadershipRosterSource = 'live';

export const leadershipRosterSource: LeadershipRosterSource = FIREBASE_USE_EMULATORS ? 'live' : LEADERSHIP_ROSTER_RELEASE;

/** The date the static roster was last reviewed; shown only with the `static` release. */
export const LEADERSHIP_ROSTER_AS_OF = '2026-12-23';
