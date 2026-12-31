import type { OperationLock } from './operation-lock';

export type AsyncButton = HTMLButtonElement | HTMLInputElement;

export interface AsyncActionHandle {
  busy: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  reset: () => void;
}

const SUCCESS_MS = 2500;
const successTimers = new WeakMap<HTMLElement, number>();

/** Shows the success look on a button briefly. The outcome must also be stated in text near it. */
export function flashButtonSuccess(button: HTMLElement): void {
  window.clearTimeout(successTimers.get(button));
  button.classList.add('is-success');
  successTimers.set(
    button,
    window.setTimeout(() => button.classList.remove('is-success'), SUCCESS_MS),
  );
}

/**
 * Prevents duplicate submissions and shows immediate loading feedback on a button.
 * When a shared OperationLock is provided, all locked actions compete for one gate.
 * `owns` lets a page hand the button to a newer action (for example after an account change): once it
 * returns false, this action's cleanup no longer touches the button.
 */
export function createAsyncAction(
  button: AsyncButton,
  labels?: { busy?: string },
  lock?: OperationLock,
  options: { owns?: () => boolean } = {},
): AsyncActionHandle {
  let localBusy = false;
  const idleLabel = button.textContent ?? (button instanceof HTMLInputElement ? button.value : '');

  const setBusy = (next: boolean, message?: string) => {
    localBusy = next;
    if (options.owns && !options.owns()) return;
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
