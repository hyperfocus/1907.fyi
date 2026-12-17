import { FIREBASE_USE_EMULATORS, isFirebaseConfigured } from '../lib/firebase/config';
import {
  isItemSaved,
  removeSavedItemByTarget,
  saveItem,
} from '../lib/firebase/saved-items';
import {
  signInWithGoogle,
  subscribeToAuthSession,
  type AuthSession,
} from '../lib/firebase/session';
import { isSavedItemType, savedItemDocumentId, type SavedItemType } from '../lib/saved/types';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';

function paintControl(button: HTMLButtonElement, saved: boolean, signedIn: boolean) {
  const label = button.querySelector('[data-save-label]');
  const unsavedIcon = button.querySelector('[data-save-icon-unsaved]');
  const savedIcon = button.querySelector('[data-save-icon-saved]');
  button.setAttribute('aria-pressed', saved ? 'true' : 'false');
  button.dataset.saveState = saved ? 'saved' : 'unsaved';
  if (label) label.textContent = saved ? 'Saved' : 'Save';
  if (unsavedIcon instanceof HTMLElement) unsavedIcon.hidden = saved;
  if (savedIcon instanceof HTMLElement) savedIcon.hidden = !saved;
  button.setAttribute(
    'aria-label',
    !signedIn ? 'Sign in to save this item' : saved ? 'Remove from saved items' : 'Save for later',
  );
}

function clearControls(signedIn: boolean) {
  for (const node of document.querySelectorAll<HTMLButtonElement>('[data-save-control]')) {
    paintControl(node, false, signedIn);
    delete node.dataset.saveId;
  }
}

async function readIsItemSaved(
  uid: string,
  type: SavedItemType,
  sourceId: string,
  occurrenceId: string | null,
): Promise<boolean> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.isItemSaved;
    if (hook) return hook(uid, type, sourceId, occurrenceId);
  }
  return isItemSaved(uid, type, sourceId, occurrenceId);
}

let started = false;
const lock = new OperationLock();

export function initSaveControls(): void {
  if (started || !isFirebaseConfigured()) return;
  started = true;

  let session: AuthSession = {
    user: null,
    profile: null,
    role: null,
    configured: true,
    status: 'initializing',
    error: null,
  };
  let authGeneration = 0;
  let actorUid: string | null = null;

  const isCurrent = (expectedGen: number, expectedUid: string | null) =>
    expectedGen === authGeneration && actorUid === expectedUid;

  const syncControl = async (
    button: HTMLButtonElement,
    expectedGen: number,
    expectedUid: string | null,
  ) => {
    const type = button.getAttribute('data-save-type');
    const sourceId = button.getAttribute('data-save-source');
    const occurrenceId = button.getAttribute('data-save-occurrence');
    if (!isSavedItemType(type) || !sourceId) return;

    if (!expectedUid) {
      if (isCurrent(expectedGen, expectedUid) && button.isConnected) {
        paintControl(button, false, false);
      }
      return;
    }

    try {
      const saved = await readIsItemSaved(expectedUid, type, sourceId, occurrenceId);
      if (!isCurrent(expectedGen, expectedUid) || !button.isConnected) return;
      paintControl(button, saved, true);
    } catch {
      if (!isCurrent(expectedGen, expectedUid) || !button.isConnected) return;
      paintControl(button, false, true);
    }
  };

  const refreshAll = (expectedGen: number, expectedUid: string | null) => {
    for (const node of document.querySelectorAll<HTMLButtonElement>('[data-save-control]')) {
      void syncControl(node, expectedGen, expectedUid);
    }
  };

  subscribeToAuthSession((next) => {
    const nextUid = next.user?.uid ?? null;
    const replaced = actorUid !== nextUid;
    session = next;
    if (replaced) {
      authGeneration += 1;
      actorUid = nextUid;
      // Drop prior account bookmark chrome before any delayed read can repaint it.
      clearControls(Boolean(nextUid));
    }
    refreshAll(authGeneration, actorUid);
  });

  document.addEventListener('1907:saved-controls-refresh', () => {
    refreshAll(authGeneration, actorUid);
  });

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('[data-save-control]');
    if (!(button instanceof HTMLButtonElement)) return;
    event.preventDefault();

    void lock.run(async () => {
      const typeAttr = button.getAttribute('data-save-type');
      const sourceId = button.getAttribute('data-save-source');
      const occurrenceId = button.getAttribute('data-save-occurrence');
      if (!isSavedItemType(typeAttr) || !sourceId) return;
      const type = typeAttr as SavedItemType;

      let uid = session.user?.uid ?? null;
      if (!uid) {
        try {
          const profile = await signInWithGoogle();
          uid = profile.uid;
        } catch (error) {
          notify(humanizeError(error), 'error');
          return;
        }
      }

      // Bind the write to the account that is active after any sign-in side effects.
      if (!uid || actorUid !== uid) return;
      const writeGen = authGeneration;
      const writeUid = uid;
      const currentlySaved = button.dataset.saveState === 'saved';
      button.disabled = true;
      try {
        if (currentlySaved) {
          await removeSavedItemByTarget({ uid: writeUid, type, sourceId, occurrenceId });
          if (!isCurrent(writeGen, writeUid)) return;
          paintControl(button, false, true);
          notify('Removed from saved items.', 'info');
        } else {
          await saveItem({ uid: writeUid, type, sourceId, occurrenceId });
          if (!isCurrent(writeGen, writeUid)) return;
          paintControl(button, true, true);
          button.dataset.saveId = savedItemDocumentId(type, sourceId, occurrenceId);
          notify('Saved to My 1907.', 'success');
        }
        if (!isCurrent(writeGen, writeUid)) return;
        document.dispatchEvent(
          new CustomEvent('1907:saved-items-changed', {
            detail: {
              type,
              sourceId,
              occurrenceId,
              saved: !currentlySaved,
              uid: writeUid,
            },
          }),
        );
      } catch (error) {
        if (!isCurrent(writeGen, writeUid)) return;
        notify(humanizeError(error), 'error');
      } finally {
        if (isCurrent(writeGen, writeUid)) button.disabled = false;
      }
    });
  });
}

if (typeof document !== 'undefined') {
  initSaveControls();
}
