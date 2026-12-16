export type AsyncButton = HTMLButtonElement | HTMLInputElement;

export interface AsyncActionHandle {
  busy: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  reset: () => void;
}

/**
 * Prevents duplicate submissions and shows immediate loading feedback on a button.
 */
export function createAsyncAction(button: AsyncButton, labels?: { busy?: string }): AsyncActionHandle {
  let busy = false;
  const idleLabel = button.textContent ?? (button instanceof HTMLInputElement ? button.value : '');

  const setBusy = (next: boolean, message?: string) => {
    busy = next;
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
      return busy;
    },
    async run(work) {
      if (busy || button.disabled) return undefined;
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
