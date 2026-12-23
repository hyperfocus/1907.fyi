import { FIREBASE_USE_EMULATORS } from '../firebase/config';

/**
 * Where /learn/leadership-directory/ gets its officeholders.
 *
 * - `static`: names and biographies from src/content/organization/leadership-roster.yaml, rendered
 *   into the page. No portraits.
 * - `live`: the page renders role text only and fills names, biographies and portraits from the
 *   published `organizationPublicLeaders` records, so no name is in the HTML or the search index.
 *
 * Change the release value to `live` only after Scott approves enabling the organization release
 * control and Cloud Storage, and the reviewed roster has been imported and published
 * (docs/ORGANIZATION.md#leadership-directory). Then remove the names from leadership-roster.yaml.
 * Emulator builds always use the live directory so browser tests exercise it.
 */
export type LeadershipRosterSource = 'static' | 'live';

export const LEADERSHIP_ROSTER_RELEASE: LeadershipRosterSource = 'static';

export const leadershipRosterSource: LeadershipRosterSource = FIREBASE_USE_EMULATORS ? 'live' : LEADERSHIP_ROSTER_RELEASE;

/** The date the static roster was last reviewed. */
export const LEADERSHIP_ROSTER_AS_OF = '2026-12-23';
