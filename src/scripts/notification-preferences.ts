import {
  getNotificationPreferences,
  resetNotificationPreferences,
  saveNotificationPreferences,
} from '../lib/firebase/notification-preferences';
import {
  listNotificationDevices,
  removeNotificationDevice,
  setNotificationDeviceEnabled,
  upsertNotificationDevice,
} from '../lib/firebase/notification-devices';
import {
  getFcmRegistrationToken,
  isWebPushSupported,
  requestNotificationPermission,
  resetMessagingClient,
  revokeFcmRegistrationToken,
} from '../lib/firebase/messaging';
import {
  currentOwnerMutationGeneration,
  prepareSharedDeviceTokenForAccount,
  readPushTokenOwner,
} from '../lib/firebase/notification-session';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { sendCurrentDeviceTestNotification, currentDeviceIdFromToken } from '../lib/firebase/notification-test';
import { canManageCalendarEvents, canManageVolunteers } from '../lib/access';
import type { SiteRole } from '../lib/access';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { deviceDocumentId, isIosHomeScreenRequired } from '../lib/notifications/devices';
import {
  describePushState,
  describeTestPush,
  deviceDisplayName,
  type PushFacts,
} from '../lib/notifications/device-state';
import { categoryLabels, reminderOffsetLabels } from '../lib/notifications/labels';
import {
  DEFAULT_VOLUNTEER_OFFSETS,
  DEFAULT_EVENT_OFFSETS,
  defaultNotificationPreferences,
} from '../lib/notifications/preferences';
import {
  MAX_REMINDER_OFFSETS,
  NOTIFICATION_CATEGORIES,
  REMINDER_OFFSETS,
  type NotificationCategory,
  type NotificationDeviceDoc,
  type NotificationPreferences,
  type ReminderOffset,
  isTimedCategory,
} from '../lib/notifications/types';
import { createAsyncAction, flashButtonSuccess } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';

function el<T extends HTMLElement>(selector: string): T | null {
  return document.querySelector(selector);
}

function minuteToTimeValue(minute: number): string {
  const hours = Math.floor(minute / 60);
  const mins = minute % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function timeValueToMinute(value: string): number {
  const [hours, mins] = value.split(':').map((part) => Number(part));
  if (!Number.isFinite(hours) || !Number.isFinite(mins)) return 0;
  return Math.min(1439, Math.max(0, hours * 60 + mins));
}

function isStandaloneDisplay(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    ('standalone' in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
  );
}

function shortDate(value: unknown): string | null {
  const date =
    value instanceof Date
      ? value
      : value && typeof (value as { toDate?: unknown }).toDate === 'function'
        ? (value as { toDate: () => Date }).toDate()
        : null;
  return date ? date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null;
}

/** What was read about this browser. Account preferences are added when it is described. */
type DeviceView = {
  facts: Omit<PushFacts, 'masterEnabled' | 'pushOptIn'>;
  /** Null when the list could not be read. */
  devices: NotificationDeviceDoc[] | null;
  devicesError: string | null;
  currentId: string | null;
};

let preferencesPageInitialized = false;

export function initNotificationPreferences(): void {
  const root = el<HTMLElement>('[data-notification-prefs]');
  if (!root || !isFirebaseConfigured()) return;
  if (preferencesPageInitialized) return;
  preferencesPageInitialized = true;

  const status = el<HTMLElement>('[data-notification-prefs-status]');
  const form = el<HTMLFormElement>('[data-notification-prefs-form]');
  const devicesList = el<HTMLUListElement>('[data-notification-devices]');
  const saveButton = el<HTMLButtonElement>('[data-notification-prefs-save]');
  const resetButton = el<HTMLButtonElement>('[data-notification-prefs-reset]');
  const saveStatus = el<HTMLElement>('[data-notification-save-status]');
  const enableButton = el<HTMLButtonElement>('[data-notification-enable-push]');
  const enableReason = el<HTMLElement>('[data-notification-enable-reason]');
  const disableButton = el<HTMLButtonElement>('[data-notification-disable-push]');
  const disableReason = el<HTMLElement>('[data-notification-disable-reason]');
  const testButton = el<HTMLButtonElement>('[data-notification-test-push]');
  const testReason = el<HTMLElement>('[data-notification-test-reason]');
  const testStatus = el<HTMLElement>('[data-notification-test-status]');
  const adminPrefs = el<HTMLElement>('[data-notification-admin-prefs]');
  const deviceSummary = el<HTMLElement>('[data-notification-device-summary]');
  const deviceHeadline = el<HTMLElement>('[data-notification-device-headline]');
  const accountState = el<HTMLElement>('[data-notification-account-state]');
  const permissionState = el<HTMLElement>('[data-notification-permission-state]');
  const deviceState = el<HTMLElement>('[data-notification-device-state]');
  const eligibility = el<HTMLElement>('[data-notification-device-eligibility]');
  if (!form || !saveButton || !resetButton || !enableButton || !disableButton || !testButton) return;

  let authGeneration = 0;
  /** Bumped on account change and after local saves so in-flight loads cannot wipe the form. */
  let loadGeneration = 0;
  let actorUid: string | null = null;
  let actorRole: SiteRole | null = null;
  /** The saved preferences. Unsaved edits stay in the form until a save succeeds. */
  let prefs = defaultNotificationPreferences();
  let loadState: 'loading' | 'ready' | 'failed' = 'loading';
  let view: DeviceView | null = null;
  let inspection = 0;
  const lock = new OperationLock();

  const setStatus = (message: string) => {
    if (status) status.textContent = message;
  };

  const paintAdminSection = () => {
    if (!adminPrefs) return;
    const calendar = canManageCalendarEvents(actorRole);
    const volunteers = canManageVolunteers(actorRole);
    adminPrefs.hidden = !(calendar || volunteers);
    for (const node of adminPrefs.querySelectorAll<HTMLElement>('[data-admin-category]')) {
      const category = node.getAttribute('data-admin-category');
      node.hidden = category === 'calendarDraftReviews' ? !calendar : category === 'volunteerDraftReviews' ? !volunteers : true;
    }
  };

  const readForm = (): NotificationPreferences => {
    const next = defaultNotificationPreferences();
    next.masterEnabled = Boolean(form?.querySelector<HTMLInputElement>('[name="masterEnabled"]')?.checked);
    next.pushOptIn = Boolean(form?.querySelector<HTMLInputElement>('[name="pushOptIn"]')?.checked);
    next.quietHours.enabled = Boolean(form?.querySelector<HTMLInputElement>('[name="quietEnabled"]')?.checked);
    next.quietHours.startMinute = timeValueToMinute(
      form?.querySelector<HTMLInputElement>('[name="quietStart"]')?.value || '21:00',
    );
    next.quietHours.endMinute = timeValueToMinute(
      form?.querySelector<HTMLInputElement>('[name="quietEnd"]')?.value || '07:00',
    );

    for (const category of NOTIFICATION_CATEGORIES) {
      if (category === 'deviceTest') {
        next.categories.deviceTest = { enabled: true };
        continue;
      }
      const enabled = Boolean(
        form?.querySelector<HTMLInputElement>(`[name="cat-${category}-enabled"]`)?.checked,
      );
      if (isTimedCategory(category)) {
        const offsets: ReminderOffset[] = [];
        for (const offset of REMINDER_OFFSETS) {
          const checked = form?.querySelector<HTMLInputElement>(
            `[name="cat-${category}-offset-${offset}"]`,
          )?.checked;
          if (checked) offsets.push(offset);
        }
        next.categories[category] = {
          enabled,
          offsets,
        };
      } else {
        next.categories[category] = { enabled };
      }
    }
    return next;
  };

  const paintForm = (value: NotificationPreferences) => {
    if (!form) return;
    const master = form.querySelector<HTMLInputElement>('[name="masterEnabled"]');
    if (master) master.checked = value.masterEnabled;
    const push = form.querySelector<HTMLInputElement>('[name="pushOptIn"]');
    if (push) push.checked = value.pushOptIn;
    const quietEnabled = form.querySelector<HTMLInputElement>('[name="quietEnabled"]');
    if (quietEnabled) quietEnabled.checked = value.quietHours.enabled;
    const quietStart = form.querySelector<HTMLInputElement>('[name="quietStart"]');
    if (quietStart) quietStart.value = minuteToTimeValue(value.quietHours.startMinute);
    const quietEnd = form.querySelector<HTMLInputElement>('[name="quietEnd"]');
    if (quietEnd) quietEnd.value = minuteToTimeValue(value.quietHours.endMinute);

    for (const category of NOTIFICATION_CATEGORIES) {
      const enabled = form.querySelector<HTMLInputElement>(`[name="cat-${category}-enabled"]`);
      if (enabled) enabled.checked = value.categories[category].enabled;
      if (isTimedCategory(category)) {
        const selected = new Set(value.categories[category].offsets ?? []);
        for (const offset of REMINDER_OFFSETS) {
          const box = form.querySelector<HTMLInputElement>(`[name="cat-${category}-offset-${offset}"]`);
          if (box) box.checked = selected.has(offset);
        }
      }
    }
  };

  const text = (node: HTMLElement | null, message: string) => {
    if (node) node.textContent = message;
  };

  const isCurrent = (uid: string, generation: number) => generation === authGeneration && actorUid === uid;

  /** A disabled action always says why. `reason` null means available. */
  const setAvailable = (button: HTMLButtonElement, note: HTMLElement | null, reason: string | null) => {
    if (!button.classList.contains('is-loading')) button.disabled = reason !== null;
    if (note) {
      note.textContent = reason ?? '';
      note.hidden = !reason;
    }
  };

  /** Applies to every control. Device rules come from describePushState. */
  const pageBlocked = (): string | null => {
    if (!actorUid) return 'Sign in to change these settings.';
    if (!operationalMutationsAllowed()) return 'Changes are not available on this copy of the site.';
    if (loadState === 'failed') return 'Your settings could not be loaded. Reload this page to try again.';
    if (loadState === 'loading') return 'Loading your settings…';
    return null;
  };

  const currentState = () =>
    view && describePushState({ ...view.facts, masterEnabled: prefs.masterEnabled, pushOptIn: prefs.pushOptIn });

  const paintControls = () => {
    if (lock.isBusy) {
      for (const button of [saveButton, resetButton, enableButton, disableButton, testButton]) {
        if (!button.classList.contains('is-loading')) button.disabled = true;
      }
      return;
    }
    const blocked = pageBlocked();
    setAvailable(saveButton, null, blocked);
    setAvailable(resetButton, null, blocked);
    if (blocked) text(saveStatus, blocked);
    else if (saveStatus?.textContent === 'Loading your settings…') text(saveStatus, '');

    const state = currentState();
    const checking = 'Checking this device…';
    setAvailable(enableButton, enableReason, blocked ?? (state ? state.enableBlocked : checking));
    setAvailable(testButton, testReason, blocked ?? (state ? state.testBlocked : checking));
    setAvailable(
      disableButton,
      disableReason,
      blocked ?? (prefs.pushOptIn ? null : 'Browser push is already off for this account.'),
    );
  };
  lock.subscribe(paintControls);

  const paintDeviceStatus = () => {
    const state = currentState();
    const checking = 'Checking…';
    if (deviceSummary) deviceSummary.dataset.tone = state?.tone ?? 'unknown';
    text(deviceHeadline, state?.headline ?? (actorUid ? 'Checking this device…' : 'Sign in to check this device.'));
    text(accountState, state?.account ?? checking);
    text(permissionState, state?.permission ?? checking);
    text(deviceState, state?.device ?? checking);
    text(eligibility, state?.eligibility ?? checking);
    paintControls();
  };

  const listMessage = (message: string) => {
    const li = document.createElement('li');
    li.className = 'text-sm text-muted dark:text-mist';
    li.textContent = message;
    devicesList?.replaceChildren(li);
  };

  const deviceRow = (device: NotificationDeviceDoc, current: boolean, uid: string, generation: number) => {
    const name = deviceDisplayName(device);
    const li = document.createElement('li');
    li.className =
      'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 dark:border-line-dark';
    li.dataset.deviceCurrent = String(current);

    const about = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'flex flex-wrap items-center gap-x-2 font-bold';
    const nameText = document.createElement('span');
    nameText.textContent = name;
    title.append(nameText);
    if (current) {
      const badge = document.createElement('span');
      badge.className = 'source-tag';
      badge.textContent = 'This browser';
      title.append(badge);
    }
    const meta = document.createElement('p');
    meta.className = 'text-sm text-muted dark:text-mist';
    const registered = shortDate(device.createdAt);
    meta.textContent = [device.enabled ? 'Turned on' : 'Turned off', registered && `registered ${registered}`]
      .filter(Boolean)
      .join(' · ');
    about.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'flex flex-wrap gap-2';
    const action = (
      label: string,
      busy: string,
      className: string,
      done: string,
      work: () => Promise<void>,
      question?: string,
    ) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.textContent = label;
      button.setAttribute('aria-label', `${label} ${name}${current ? ' (this browser)' : ''}`);
      const handle = createAsyncAction(button, { busy }, lock);
      button.addEventListener('click', () => {
        if (handle.busy || !isCurrent(uid, generation)) return;
        if (question && !window.confirm(question)) return;
        void handle.run(async () => {
          try {
            await work();
            if (!isCurrent(uid, generation)) return;
            await refreshDevice(uid, generation);
            if (isCurrent(uid, generation)) notify(done, 'success');
          } catch (error) {
            if (isCurrent(uid, generation)) notify(humanizeError(error), 'error');
          }
        });
      });
      actions.append(button);
    };
    action(
      device.enabled ? 'Turn off' : 'Turn on',
      device.enabled ? 'Turning off…' : 'Turning on…',
      'btn btn-secondary text-sm',
      `${name} is turned ${device.enabled ? 'off' : 'on'}.`,
      () => setNotificationDeviceEnabled(uid, device.id, !device.enabled),
    );
    action(
      'Remove',
      'Removing…',
      'btn btn-danger text-sm',
      `${name} was removed.`,
      () => removeNotificationDevice(uid, device.id),
      `Remove ${name}? It will stop receiving push notifications until push is enabled on it again.`,
    );
    li.append(about, actions);
    return li;
  };

  const paintDevices = (uid: string, generation: number) => {
    if (!view) return;
    if (!view.devices) {
      listMessage(view.devicesError ?? 'Your registered devices could not be loaded. Reload this page to try again.');
      return;
    }
    if (view.devices.length === 0) {
      listMessage('No devices registered for push yet.');
      return;
    }
    const { currentId } = view;
    const ordered = [...view.devices].sort((x, y) => Number(y.id === currentId) - Number(x.id === currentId));
    devicesList?.replaceChildren(...ordered.map((device) => deviceRow(device, device.id === currentId, uid, generation)));
  };

  const inspectDevice = async (uid: string): Promise<DeviceView> => {
    const supported = await isWebPushSupported();
    const permission: PushFacts['permission'] = typeof Notification === 'undefined' ? 'default' : Notification.permission;
    let devices: NotificationDeviceDoc[] | null = null;
    let devicesError: string | null = null;
    try {
      devices = await listNotificationDevices(uid);
    } catch (error) {
      devicesError = humanizeError(error);
    }

    // The locally remembered registration still names this browser when no token can be read.
    const owner = readPushTokenOwner();
    let currentId = owner?.uid === uid ? deviceDocumentId(owner.tokenFingerprint) : null;
    let registration: PushFacts['registration'] = 'missing';
    if (supported && permission === 'granted') {
      // A failed lookup is not the same answer as "not registered".
      const token = await getFcmRegistrationToken().catch(() => null);
      if (token) currentId = await currentDeviceIdFromToken(token);
      const current = devices?.find((device) => device.id === currentId);
      if (!token || !devices) registration = 'unknown';
      else if (current) registration = current.enabled ? 'active' : 'off';
    }
    return {
      facts: {
        supported,
        iosHomeScreenRequired: isIosHomeScreenRequired(navigator.userAgent, isStandaloneDisplay()),
        permission,
        registration,
      },
      devices,
      devicesError,
      currentId,
    };
  };

  /** The only place device facts are read. Status lines, buttons and the list are all drawn from the result. */
  const refreshDevice = async (uid: string, generation: number) => {
    inspection += 1;
    const mine = inspection;
    const next = await inspectDevice(uid);
    if (mine !== inspection || !isCurrent(uid, generation)) return;
    view = next;
    paintDeviceStatus();
    paintDevices(uid, generation);
  };

  const savePreferences = async (
    uid: string,
    generation: number,
    write: () => Promise<NotificationPreferences>,
    done: string,
    button: HTMLButtonElement,
  ) => {
    try {
      const saved = await write();
      if (!isCurrent(uid, generation)) return;
      // Invalidate in-flight preference loads from the initial page apply.
      loadGeneration += 1;
      prefs = saved;
      paintForm(prefs);
      const at = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      setStatus(done);
      text(saveStatus, `${done} ${at}`);
      notify(done, 'success');
      flashButtonSuccess(button);
      // Account settings change eligibility but not the device facts, so no new lookup is needed.
      paintDeviceStatus();
    } catch (error) {
      if (!isCurrent(uid, generation)) return;
      const message = `Not saved. ${humanizeError(error)}`;
      setStatus(message);
      text(saveStatus, message);
      notify(message, 'error');
    }
  };

  const saveAction = createAsyncAction(saveButton, { busy: 'Saving…' }, lock);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const uid = actorUid;
    const generation = authGeneration;
    if (!uid || pageBlocked() || saveAction.busy) return;
    const next = readForm();
    const tooMany = NOTIFICATION_CATEGORIES.some(
      (category) => isTimedCategory(category) && (next.categories[category].offsets ?? []).length > MAX_REMINDER_OFFSETS,
    );
    if (tooMany) {
      const message = `Not saved. Choose at most ${MAX_REMINDER_OFFSETS} reminder times per category.`;
      text(saveStatus, message);
      notify(message, 'error');
      return;
    }
    void saveAction.run(() =>
      savePreferences(uid, generation, () => saveNotificationPreferences(uid, next), 'Preferences saved.', saveButton),
    );
  });

  form.addEventListener('input', () => {
    if (!pageBlocked()) text(saveStatus, 'You have unsaved changes.');
  });

  const resetAction = createAsyncAction(resetButton, { busy: 'Resetting…' }, lock);
  resetButton.addEventListener('click', () => {
    const uid = actorUid;
    const generation = authGeneration;
    if (!uid || pageBlocked()) return;
    void resetAction.run(() =>
      savePreferences(uid, generation, () => resetNotificationPreferences(uid), 'Defaults restored and saved.', resetButton),
    );
  });

  /** Saves only the account push setting, and leaves other unsaved form edits alone. */
  const savePushOptIn = async (uid: string, generation: number, pushOptIn: boolean) => {
    const saved = await saveNotificationPreferences(uid, { ...prefs, pushOptIn });
    if (!isCurrent(uid, generation)) return;
    prefs = saved;
    const box = form.querySelector<HTMLInputElement>('[name="pushOptIn"]');
    if (box) box.checked = pushOptIn;
  };

  const enroll = async (uid: string, generation: number): Promise<string | null> => {
    const permission = await requestNotificationPermission();
    if (!isCurrent(uid, generation)) return null;
    if (permission !== 'granted') return 'Push was not enabled because notification permission was not granted.';

    const owner = readPushTokenOwner();
    const earlier = new Set([view?.currentId, owner?.uid === uid ? deviceDocumentId(owner.tokenFingerprint) : null]);
    const token = await prepareSharedDeviceTokenForAccount(uid);
    if (!isCurrent(uid, generation)) return null;
    if (!token) {
      return 'This device could not be registered. Reload this page and try again. If you just switched accounts, sign out and back in first.';
    }
    const saved = await upsertNotificationDevice({
      uid,
      token,
      enabled: true,
      ownerMutationGeneration: currentOwnerMutationGeneration(),
    });
    if (!isCurrent(uid, generation)) return null;
    // Registering again replaces this browser's token. Its earlier entry can no longer receive anything.
    for (const id of earlier) {
      if (!id || id === saved.id || !view?.devices?.some((device) => device.id === id)) continue;
      await removeNotificationDevice(uid, id).catch(() => undefined);
    }
    if (!isCurrent(uid, generation)) return null;
    await savePushOptIn(uid, generation, true);
    return null;
  };

  const enableAction = createAsyncAction(enableButton, { busy: 'Enabling…' }, lock);
  enableButton.addEventListener('click', () => {
    const uid = actorUid;
    const generation = authGeneration;
    if (!uid || pageBlocked()) return;
    void enableAction.run(async () => {
      let problem: string | null;
      try {
        problem = await enroll(uid, generation);
      } catch (error) {
        problem = humanizeError(error);
      }
      if (!isCurrent(uid, generation)) return;
      await refreshDevice(uid, generation);
      if (!isCurrent(uid, generation)) return;
      if (problem) {
        notify(problem, 'error');
        return;
      }
      notify('This device is registered for push notifications.', 'success');
      flashButtonSuccess(enableButton);
    });
  });

  const disableAction = createAsyncAction(disableButton, { busy: 'Turning off…' }, lock);
  disableButton.addEventListener('click', () => {
    const uid = actorUid;
    const generation = authGeneration;
    if (!uid || pageBlocked() || disableAction.busy) return;
    if (!window.confirm('Turn off push for this account? None of your devices will receive push notifications.')) return;
    void disableAction.run(async () => {
      try {
        // The account setting stops every device, so it is saved before this browser's registration is removed.
        await savePushOptIn(uid, generation, false);
        if (!isCurrent(uid, generation)) return;
        const currentId = view?.currentId;
        if (currentId && view?.devices?.some((device) => device.id === currentId)) {
          await removeNotificationDevice(uid, currentId).catch(() => undefined);
        }
        await revokeFcmRegistrationToken();
        if (!isCurrent(uid, generation)) return;
        resetMessagingClient();
        await refreshDevice(uid, generation);
        if (isCurrent(uid, generation)) notify('Push is off for this account.', 'success');
      } catch (error) {
        if (isCurrent(uid, generation)) notify(humanizeError(error), 'error');
      }
    });
  });

  const testAction = createAsyncAction(testButton, { busy: 'Sending…' }, lock);
  testButton.addEventListener('click', () => {
    const uid = actorUid;
    const generation = authGeneration;
    if (!uid || pageBlocked()) return;
    void testAction.run(async () => {
      text(testStatus, 'Sending a test to this device…');
      let result: Awaited<ReturnType<typeof sendCurrentDeviceTestNotification>>;
      try {
        const token = await getFcmRegistrationToken();
        if (!isCurrent(uid, generation)) return;
        result = token
          ? await sendCurrentDeviceTestNotification(await currentDeviceIdFromToken(token))
          : { ok: false, accepted: false, message: 'This device’s registration could not be read. Reload this page and try again.' };
      } catch (error) {
        result = { ok: false, accepted: false, message: humanizeError(error) };
      }
      if (!isCurrent(uid, generation)) return;
      const at = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      const shown = describeTestPush(result, at);
      text(testStatus, shown.status);
      notify(shown.toast, shown.tone);
      if (result.inboxWritten) window.dispatchEvent(new CustomEvent('1907:notifications-changed'));
      // An expired registration is removed by the service, so read the device again.
      if (!result.accepted) await refreshDevice(uid, generation);
    });
  });

  // Permission can be changed in browser settings while this page is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !actorUid || !view || typeof Notification === 'undefined') return;
    if (Notification.permission !== view.facts.permission) void refreshDevice(actorUid, authGeneration);
  });

  const apply = (session: AuthSession) => {
    const sessionUid = session.user?.uid ?? null;
    actorRole = session.role;
    paintAdminSection();

    // Profile snapshot refreshes re-emit the same uid. Do not wipe the form or
    // clear a just-saved status unless the signed-in account actually changed.
    if (sessionUid && sessionUid === actorUid) {
      return;
    }

    authGeneration += 1;
    loadGeneration += 1;
    const expectedAuth = authGeneration;
    const expectedLoad = loadGeneration;
    resetMessagingClient();

    // Clear previous account values immediately on every UID change (including
    // direct A→B switches) so stale form/device UI cannot be saved or shown.
    actorUid = sessionUid;
    prefs = defaultNotificationPreferences();
    loadState = 'loading';
    view = null;
    inspection += 1;
    paintForm(prefs);
    devicesList?.replaceChildren();
    text(saveStatus, '');
    text(testStatus, 'No test has been sent from this page yet.');
    paintDeviceStatus();

    if (!sessionUid) {
      actorRole = null;
      paintAdminSection();
      setStatus('Sign in to manage notification preferences.');
      return;
    }

    const stale = () => expectedLoad !== loadGeneration || !isCurrent(sessionUid, expectedAuth);
    void (async () => {
      setStatus('Loading preferences…');
      try {
        const loaded = await getNotificationPreferences(sessionUid);
        if (stale()) return;
        prefs = loaded;
        loadState = 'ready';
        paintForm(prefs);
        paintControls();
        setStatus('');
      } catch (error) {
        if (stale()) return;
        loadState = 'failed';
        paintControls();
        setStatus(humanizeError(error));
      }
      await refreshDevice(sessionUid, expectedAuth);
    })();
  };

  subscribeToAuthSession(apply);
}

export function preferenceCategoryCopy(category: NotificationCategory): string {
  return categoryLabels[category];
}

export function offsetCopy(offset: ReminderOffset): string {
  return reminderOffsetLabels[offset];
}

export const defaultOffsetHints = {
  volunteer: DEFAULT_VOLUNTEER_OFFSETS,
  events: DEFAULT_EVENT_OFFSETS,
};
