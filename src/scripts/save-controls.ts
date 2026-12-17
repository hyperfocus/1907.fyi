import { isSavedItemType, savedItemDocumentId, type SavedItemType } from '../lib/saved/types';
import { isFirebaseConfigured } from '../lib/firebase/config';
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

async function syncControl(button: HTMLButtonElement, session: AuthSession) {
  const type = button.getAttribute('data-save-type');
  const sourceId = button.getAttribute('data-save-source');
  const occurrenceId = button.getAttribute('data-save-occurrence');
  if (!isSavedItemType(type) || !sourceId) return;
  const signedIn = Boolean(session.user);
  if (!signedIn || !session.user) {
    paintControl(button, false, false);
    return;
  }
  try {
    const saved = await isItemSaved(session.user.uid, type, sourceId, occurrenceId);
    if (button.isConnected) paintControl(button, saved, true);
  } catch {
    if (button.isConnected) paintControl(button, false, true);
  }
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

  const refreshAll = () => {
    for (const node of document.querySelectorAll<HTMLButtonElement>('[data-save-control]')) {
      void syncControl(node, session);
    }
  };

  subscribeToAuthSession((next) => {
    session = next;
    refreshAll();
  });

  document.addEventListener('1907:saved-controls-refresh', () => refreshAll());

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

      const currentlySaved = button.dataset.saveState === 'saved';
      button.disabled = true;
      try {
        if (currentlySaved) {
          await removeSavedItemByTarget({ uid, type, sourceId, occurrenceId });
          paintControl(button, false, true);
          notify('Removed from saved items.', 'info');
        } else {
          await saveItem({ uid, type, sourceId, occurrenceId });
          paintControl(button, true, true);
          // Keep deterministic id available for tests / dashboard refresh hooks.
          button.dataset.saveId = savedItemDocumentId(type, sourceId, occurrenceId);
          notify('Saved to My 1907.', 'success');
        }
        document.dispatchEvent(
          new CustomEvent('1907:saved-items-changed', {
            detail: { type, sourceId, occurrenceId, saved: !currentlySaved },
          }),
        );
      } catch (error) {
        notify(humanizeError(error), 'error');
      } finally {
        button.disabled = false;
      }
    });
  });
}

if (typeof document !== 'undefined') {
  initSaveControls();
}
