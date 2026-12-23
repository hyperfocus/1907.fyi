/**
 * Live leadership directory: fills each role's people from the published `organizationPublicLeaders`
 * records. Static builds render the roster on the server and this script does nothing.
 */
import { renderLeaderCard } from '../lib/leadership/card';
import type { PublicLeaderRecord } from '../lib/leadership/model';

const LOAD_ERROR = 'Names and photos could not load right now. The role descriptions below are complete; try again later.';

async function fillDirectory(root: HTMLElement): Promise<void> {
  const status = root.querySelector<HTMLElement>('[data-leadership-status]');
  try {
    const [{ getFirestoreDb }, { listPublicLeaders, publicPortraitUrl }] = await Promise.all([
      import('../lib/firebase/client'),
      import('../lib/firebase/leadership-public'),
    ]);
    const db = getFirestoreDb();
    if (!db) throw new Error('Firebase is not configured.');
    const leaders = new Map<string, PublicLeaderRecord>((await listPublicLeaders(db)).map((leader) => [leader.slot, leader]));

    for (const container of root.querySelectorAll<HTMLElement>('[data-leader-people]')) {
      const cards = (container.dataset.leaderPeople ?? '')
        .split(' ')
        .flatMap((slot) => {
          const leader = leaders.get(slot);
          if (!leader) return [];
          const url = leader.portraitPath ? publicPortraitUrl(leader.portraitPath) : null;
          return [renderLeaderCard(document, { ...leader, portraitUrl: url, portraitAlt: url ? leader.portraitAlt : null })];
        });
      container.replaceChildren(...cards);
      container.hidden = cards.length === 0;
    }
    if (status) status.hidden = true;
    root.dataset.leadershipState = 'ready';
  } catch {
    if (status) {
      status.textContent = LOAD_ERROR;
      status.hidden = false;
    }
    root.dataset.leadershipState = 'error';
  }
}

const root = document.querySelector<HTMLElement>('[data-leadership-directory]');
if (root && root.dataset.source === 'live') void fillDirectory(root);
