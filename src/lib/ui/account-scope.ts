import type { AuthSession } from '../firebase/session';
import { createAsyncAction, type AsyncActionHandle, type AsyncButton } from './async-action';
import { OperationLock } from './operation-lock';

/** The account whose private state a page may show: signed in, with a loaded profile. */
export function readyUid(session: AuthSession): string | null {
  return session.status === 'ready' && session.user && session.profile ? session.user.uid : null;
}

export interface AccountScope<K extends string> {
  /** The ready account, or null while signed out, starting, or without a valid profile. */
  readonly uid: string | null;
  /** Changes with every change of the ready account. */
  readonly epoch: number;
  /** This epoch's lock; an earlier account's pending work holds only its own. */
  readonly lock: OperationLock;
  /** This epoch's handle for a button given to createAccountScope. */
  action(name: K): AsyncActionHandle | null;
  /** True while work started for (`epoch`, `uid`) may still touch the page. */
  current(epoch: number, uid: string | null): boolean;
  /**
   * Follows the session. Sign-in, sign-out, an account switch, and a profile that fails or is
   * reloading (even for the same account) each start a new epoch; returns true when one began, so
   * the page clears everything private at once.
   */
  update(session: AuthSession): boolean;
}

/**
 * Operations belong to one account epoch. Each epoch gets its own lock and button actions, so an
 * earlier account's pending work can neither block the new account nor reset its buttons, and its
 * results are dropped once `current` is false. `onBusy` follows the current epoch's lock only.
 */
export function createAccountScope<K extends string>(
  buttons: Partial<Record<K, { button: AsyncButton | null; busy: string }>>,
  options: { onBusy?: (busy: boolean) => void } = {},
): AccountScope<K> {
  let uid: string | null = null;
  let epoch = 0;
  type Operations = { lock: OperationLock; actions: Map<K, AsyncActionHandle> };
  let ops: Operations | null = null;

  const createOperations = (): Operations => {
    const lock = new OperationLock();
    const mine: Operations = { lock, actions: new Map() };
    const owns = () => ops === mine;
    for (const [name, spec] of Object.entries(buttons) as Array<[K, { button: AsyncButton | null; busy: string }]>) {
      if (spec.button) mine.actions.set(name, createAsyncAction(spec.button, { busy: spec.busy }, lock, { owns }));
    }
    lock.subscribe((busy) => {
      if (owns()) options.onBusy?.(busy);
    });
    return mine;
  };
  const renewOperations = () => {
    if (ops) for (const action of ops.actions.values()) action.reset();
    ops = createOperations();
    options.onBusy?.(false);
  };
  renewOperations();

  return {
    get uid() {
      return uid;
    },
    get epoch() {
      return epoch;
    },
    get lock() {
      return ops!.lock;
    },
    action: (name) => ops!.actions.get(name) ?? null,
    current: (token, account) => token === epoch && account !== null && uid === account,
    update(session) {
      const next = readyUid(session);
      if (next === uid) return false;
      uid = next;
      epoch += 1;
      renewOperations();
      return true;
    },
  };
}
