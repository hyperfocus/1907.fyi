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

type SaveTarget = {
  type: SavedItemType;
  sourceId: string;
  occurrenceId: string | null;
};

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

function readTarget(button: HTMLButtonElement): SaveTarget | null {
  const type = button.getAttribute('data-save-type');
  const sourceId = button.getAttribute('data-save-source');
  const occurrenceId = button.getAttribute('data-save-occurrence');
  if (!isSavedItemType(type) || !sourceId) return null;
  return { type, sourceId, occurrenceId: occurrenceId || null };
}

function sameTarget(button: HTMLButtonElement, expected: SaveTarget): boolean {
  const current = readTarget(button);
  return Boolean(
    current &&
      current.type === expected.type &&
      current.sourceId === expected.sourceId &&
      current.occurrenceId === expected.occurrenceId,
  );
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

async function writeSaveItem(input: {
  uid: string;
  type: SavedItemType;
  sourceId: string;
  occurrenceId?: string | null;
}) {
  if (FIREBASE_USE_EMULATORS) {
    const hooks = window.__1907TestAuth as
      | { saveItem?: typeof saveItem }
      | undefined;
    if (hooks?.saveItem) return hooks.saveItem(input);
  }
  return saveItem(input);
}

async function writeRemoveSavedItem(input: {
  uid: string;
  type: SavedItemType;
  sourceId: string;
  occurrenceId?: string | null;
}) {
  if (FIREBASE_USE_EMULATORS) {
    const hooks = window.__1907TestAuth as
      | { removeSavedItemByTarget?: typeof removeSavedItemByTarget }
      | undefined;
    if (hooks?.removeSavedItemByTarget) return hooks.removeSavedItemByTarget(input);
  }
  return removeSavedItemByTarget(input);
}

let started = false;
const lock = new OperationLock();
const operationGeneration = new WeakMap<HTMLButtonElement, number>();

function bumpOperation(button: HTMLButtonElement): number {
  const next = (operationGeneration.get(button) ?? 0) + 1;
  operationGeneration.set(button, next);
  return next;
}

function currentOperation(button: HTMLButtonElement): number {
  return operationGeneration.get(button) ?? 0;
}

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

  const clearControls = (signedIn: boolean) => {
    for (const node of document.querySelectorAll<HTMLButtonElement>('[data-save-control]')) {
      bumpOperation(node);
      node.disabled = false;
      paintControl(node, false, signedIn);
      delete node.dataset.saveId;
    }
  };

  const syncControl = async (
    button: HTMLButtonElement,
    expectedGen: number,
    expectedUid: string | null,
  ) => {
    const target = readTarget(button);
    if (!target) return;

    if (!expectedUid) {
      if (isCurrent(expectedGen, expectedUid) && button.isConnected) {
        bumpOperation(button);
        button.disabled = false;
        paintControl(button, false, false);
      }
      return;
    }

    const opGen = bumpOperation(button);
    try {
      const saved = await readIsItemSaved(
        expectedUid,
        target.type,
        target.sourceId,
        target.occurrenceId,
      );
      if (!isCurrent(expectedGen, expectedUid) || !button.isConnected) return;
      if (currentOperation(button) !== opGen) return;
      if (!sameTarget(button, target)) return;
      // A mid-flight write owns the control chrome until it settles.
      if (button.disabled) return;
      paintControl(button, saved, true);
    } catch {
      if (!isCurrent(expectedGen, expectedUid) || !button.isConnected) return;
      if (currentOperation(button) !== opGen) return;
      if (!sameTarget(button, target)) return;
      if (button.disabled) return;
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
      // Drop prior account bookmark chrome and re-enable any mid-write controls.
      clearControls(Boolean(nextUid));
    }
    // Keep controls in sync after navigation/bootstrap; per-control op gens ignore stale reads.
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
      const saveTarget = readTarget(button);
      if (!saveTarget) return;
      const { type, sourceId, occurrenceId } = saveTarget;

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
      if (!uid) return;
      if (actorUid && actorUid !== uid) return;
      if (!actorUid) {
        authGeneration += 1;
        actorUid = uid;
      }
      const writeGen = authGeneration;
      const writeUid = uid;
      const currentlySaved = button.dataset.saveState === 'saved';
      let opGen = bumpOperation(button);
      button.disabled = true;
      try {
        if (currentlySaved) {
          await writeRemoveSavedItem({ uid: writeUid, type, sourceId, occurrenceId });
          if (!isCurrent(writeGen, writeUid)) return;
          if (!sameTarget(button, saveTarget)) return;
          // Claim the latest op so concurrent reads cannot overwrite this result.
          opGen = bumpOperation(button);
          paintControl(button, false, true);
          notify('Removed from saved items.', 'info');
        } else {
          await writeSaveItem({ uid: writeUid, type, sourceId, occurrenceId });
          if (!isCurrent(writeGen, writeUid)) return;
          if (!sameTarget(button, saveTarget)) return;
          opGen = bumpOperation(button);
          paintControl(button, true, true);
          button.dataset.saveId = savedItemDocumentId(type, sourceId, occurrenceId);
          notify('Saved to My 1907.', 'success');
        }
        if (!isCurrent(writeGen, writeUid)) return;
        if (currentOperation(button) !== opGen) return;
        if (!sameTarget(button, saveTarget)) return;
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
        if (currentOperation(button) !== opGen) return;
        notify(humanizeError(error), 'error');
      } finally {
        if (isCurrent(writeGen, writeUid) && currentOperation(button) === opGen) {
          button.disabled = false;
        }
      }
    });
  });
}

if (typeof document !== 'undefined') {
  initSaveControls();
}
