import type { OperationLock } from './operation-lock';

export type AsyncButton = HTMLButtonElement | HTMLInputElement;

export interface AsyncActionHandle {
  busy: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  reset: () => void;
}

/**
 * Prevents duplicate submissions and shows immediate loading feedback on a button.
 * When a shared OperationLock is provided, all locked actions compete for one gate.
 */
export function createAsyncAction(
  button: AsyncButton,
  labels?: { busy?: string },
  lock?: OperationLock,
): AsyncActionHandle {
  let localBusy = false;
  const idleLabel = button.textContent ?? (button instanceof HTMLInputElement ? button.value : '');

  const setBusy = (next: boolean, message?: string) => {
    localBusy = next;
    button.disabled = next;
    button.setAttribute('aria-busy', next ? 'true' : 'false');
    button.classList.toggle('is-loading', next);
    if (button instanceof HTMLInputElement) {
      button.value = next ? (message ?? labels?.busy ?? 'Working…') : String(idleLabel);
    } else {
      button.textContent = next ? (message ?? labels?.busy ?? 'Working…') : idleLabel;
    }
  };

  return {
    get busy() {
      return localBusy || Boolean(lock?.isBusy);
    },
    async run(work) {
      if (localBusy || button.disabled || lock?.isBusy) return undefined;
      if (lock) {
        return lock.run(async () => {
          setBusy(true);
          try {
            return await work();
          } finally {
            setBusy(false);
          }
        });
      }
      setBusy(true);
      try {
        return await work();
      } finally {
        setBusy(false);
      }
    },
    reset() {
      setBusy(false);
    },
  };
}
