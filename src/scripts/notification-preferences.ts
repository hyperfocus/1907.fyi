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
} from '../lib/firebase/notification-session';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { sendCurrentDeviceTestNotification, currentDeviceIdFromToken } from '../lib/firebase/notification-test';
import { canManageCalendarEvents, canManageVolunteers } from '../lib/access';
import type { SiteRole } from '../lib/access';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { isIosHomeScreenRequired } from '../lib/notifications/devices';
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
  type NotificationPreferences,
  type ReminderOffset,
  isTimedCategory,
} from '../lib/notifications/types';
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

let preferencesPageInitialized = false;

export function initNotificationPreferences(): void {
  const root = el<HTMLElement>('[data-notification-prefs]');
  if (!root || !isFirebaseConfigured()) return;
  if (preferencesPageInitialized) return;
  preferencesPageInitialized = true;

  const status = el<HTMLElement>('[data-notification-prefs-status]');
  const form = el<HTMLFormElement>('[data-notification-prefs-form]');
  const devicesList = el<HTMLUListElement>('[data-notification-devices]');
  const pushPanel = el<HTMLElement>('[data-notification-push-panel]');
  const iosHint = el<HTMLElement>('[data-notification-ios-hint]');
  const unsupported = el<HTMLElement>('[data-notification-push-unsupported]');
  const enablePush = el<HTMLButtonElement>('[data-notification-enable-push]');
  const disablePush = el<HTMLButtonElement>('[data-notification-disable-push]');
  const resetBtn = el<HTMLButtonElement>('[data-notification-prefs-reset]');
  const adminPrefs = el<HTMLElement>('[data-notification-admin-prefs]');
  const eligibility = el<HTMLElement>('[data-notification-device-eligibility]');
  const accountState = el<HTMLElement>('[data-notification-account-state]');
  const permissionState = el<HTMLElement>('[data-notification-permission-state]');
  const deviceState = el<HTMLElement>('[data-notification-device-state]');
  const androidHint = el<HTMLElement>('[data-notification-android-hint]');
  const testPush = el<HTMLButtonElement>('[data-notification-test-push]');
  const testStatus = el<HTMLElement>('[data-notification-test-status]');

  let authGeneration = 0;
  /** Bumped on account change and after local saves so in-flight loads cannot wipe the form. */
  let loadGeneration = 0;
  let actorUid: string | null = null;
  let actorRole: SiteRole | null = null;
  let prefs = defaultNotificationPreferences();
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

  const setTestStatus = (message: string) => {
    if (testStatus) testStatus.textContent = message;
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
          offsets: offsets.slice(0, MAX_REMINDER_OFFSETS),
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

  const paintEligibility = async (uid: string, expected: number) => {
    const setAccount = (message: string) => {
      if (accountState) accountState.textContent = message;
    };
    const setPermission = (message: string) => {
      if (permissionState) permissionState.textContent = message;
    };
    const setDevice = (message: string) => {
      if (deviceState) deviceState.textContent = message;
    };
    const setEligible = (message: string) => {
      if (eligibility) eligibility.textContent = message;
    };

    setAccount(
      !prefs.masterEnabled
        ? 'Master notifications are off for this account.'
        : prefs.pushOptIn
          ? 'This account allows browser push. That preference does not register a device.'
          : 'This account has not allowed browser push yet. Saving that preference still requires device registration.',
    );

    try {
      const supported = await isWebPushSupported();
      if (expected !== authGeneration || actorUid !== uid) return;
      if (androidHint) {
        androidHint.hidden = !/Android/i.test(navigator.userAgent);
      }
      if (!supported) {
        setPermission('This browser cannot receive push notifications.');
        setDevice('This device cannot register for push.');
        setEligible('This device is not eligible for push delivery.');
        return;
      }
      const permission = typeof Notification === 'undefined' ? 'denied' : Notification.permission;
      setPermission(
        permission === 'granted'
          ? 'This browser has allowed notifications for 1907.fyi.'
          : permission === 'denied'
            ? 'Browser notification permission is blocked. Allow notifications for 1907.fyi in site settings, then enable push.'
            : 'This browser has not allowed notifications yet. Choose Enable push on this device.',
      );
      if (permission !== 'granted') {
        setDevice('This device is not registered yet.');
        setEligible('This device is not eligible until it is registered and account push is allowed.');
        return;
      }
      const token = await getFcmRegistrationToken().catch(() => null);
      if (expected !== authGeneration || actorUid !== uid) return;
      if (!token) {
        setDevice('This device is not registered for push. Enable push on this device, then send a test.');
        setEligible('This device is not eligible until it is registered.');
        return;
      }
      const deviceId = await currentDeviceIdFromToken(token);
      const devices = await listNotificationDevices(uid);
      if (expected !== authGeneration || actorUid !== uid) return;
      const current = devices.find((device) => device.id === deviceId);
      if (!current) {
        setDevice('This device is not registered for push. Enable push on this device, then send a test.');
        setEligible('This device is not eligible until it is registered.');
        return;
      }
      if (!current.enabled) {
        setDevice('This device is registered but turned off. Enable it below, then send a test.');
        setEligible('This device is not eligible while its registration is turned off.');
        return;
      }
      setDevice('This device is registered for push.');
      if (!prefs.masterEnabled || !prefs.pushOptIn) {
        setEligible('This device is registered. Turn on notifications and browser push, save preferences, then send a test.');
        return;
      }
      setEligible('This device is registered and eligible to receive push notifications.');
    } catch {
      if (expected !== authGeneration || actorUid !== uid) return;
      setEligible('Could not confirm whether this device is registered for push.');
    }
  };

  const paintDevices = async (uid: string, expected: number) => {
    if (!devicesList) return;
    try {
      const devices = await listNotificationDevices(uid);
      if (expected !== authGeneration || actorUid !== uid) return;
      devicesList.replaceChildren();
      if (devices.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'text-sm text-muted dark:text-mist';
        empty.textContent = 'No devices registered for push yet.';
        devicesList.append(empty);
        return;
      }
      for (const device of devices) {
        const li = document.createElement('li');
        li.className = 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2 dark:border-line-dark';
        const label = document.createElement('div');
        const name = document.createElement('p');
        name.className = 'font-bold';
        name.textContent = device.label;
        const meta = document.createElement('p');
        meta.className = 'text-xs text-muted dark:text-mist';
        meta.textContent = `${device.platform} · ${device.enabled ? 'Enabled' : 'Disabled'}`;
        label.append(name, meta);
        const actions = document.createElement('div');
        actions.className = 'flex gap-2';
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'btn btn-secondary';
        toggle.textContent = device.enabled ? 'Disable' : 'Enable';
        toggle.addEventListener('click', () => {
          const deviceUid = uid;
          const deviceGen = authGeneration;
          void lock.run(async () => {
            if (deviceGen !== authGeneration || actorUid !== deviceUid) return;
            await setNotificationDeviceEnabled(deviceUid, device.id, !device.enabled);
            if (deviceGen !== authGeneration || actorUid !== deviceUid) return;
            await paintDevices(deviceUid, deviceGen);
          });
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-secondary';
        remove.textContent = 'Remove';
        remove.addEventListener('click', () => {
          const deviceUid = uid;
          const deviceGen = authGeneration;
          void lock.run(async () => {
            if (deviceGen !== authGeneration || actorUid !== deviceUid) return;
            await removeNotificationDevice(deviceUid, device.id);
            if (deviceGen !== authGeneration || actorUid !== deviceUid) return;
            await paintDevices(deviceUid, deviceGen);
          });
        });
        actions.append(toggle, remove);
        li.append(label, actions);
        devicesList.append(li);
      }
    } catch (error) {
      if (expected !== authGeneration || actorUid !== uid) return;
      devicesList.replaceChildren();
      const li = document.createElement('li');
      li.className = 'text-sm text-muted dark:text-mist';
      li.textContent = humanizeError(error);
      devicesList.append(li);
    }
  };

  const refreshPushChrome = async () => {
    const supported = await isWebPushSupported();
    if (unsupported) unsupported.hidden = supported;
    if (pushPanel) pushPanel.hidden = !supported;
    if (iosHint) {
      iosHint.hidden = !isIosHomeScreenRequired(navigator.userAgent, isStandaloneDisplay());
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'denied' && unsupported) {
      unsupported.hidden = false;
      unsupported.textContent =
        'Browser notification permission is blocked. Use site settings to allow notifications for 1907.fyi, then try again.';
    }
  };

  const savePrefs = async () => {
    const saveUid = actorUid;
    const saveGen = authGeneration;
    if (!saveUid || !operationalMutationsAllowed()) {
      setStatus('Preference writes are unavailable in this environment.');
      notify('Notification preference writes are unavailable in this environment.');
      return;
    }
    await lock.run(async () => {
      if (saveGen !== authGeneration || actorUid !== saveUid) return;
      try {
        prefs = readForm();
        for (const category of NOTIFICATION_CATEGORIES) {
          if (!isTimedCategory(category)) continue;
          const offsets = prefs.categories[category].offsets ?? [];
          if (offsets.length > MAX_REMINDER_OFFSETS) {
            notify(`Choose at most ${MAX_REMINDER_OFFSETS} reminder times per category.`);
            return;
          }
        }
        const saved = await saveNotificationPreferences(saveUid, prefs);
        if (saveGen !== authGeneration || actorUid !== saveUid) return;
        // Invalidate in-flight preference loads from the initial page apply.
        loadGeneration += 1;
        prefs = saved;
        paintForm(prefs);
        await paintEligibility(saveUid, saveGen);
        setStatus('Preferences saved.');
        notify('Notification preferences saved.');
      } catch (error) {
        if (saveGen !== authGeneration || actorUid !== saveUid) return;
        setStatus(humanizeError(error));
        notify(humanizeError(error));
      }
    });
  };

  // Delegate from the page root so a replaced form node cannot drop the listener.
  root.addEventListener('submit', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLFormElement)) return;
    if (!target.matches('[data-notification-prefs-form]')) return;
    event.preventDefault();
    event.stopPropagation();
    void savePrefs();
  });

  form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.addEventListener('click', (event) => {
    event.preventDefault();
    void savePrefs();
  });

  resetBtn?.addEventListener('click', () => {
    const resetUid = actorUid;
    const resetGen = authGeneration;
    if (!resetUid || !operationalMutationsAllowed()) {
      notify('Notification preference writes are unavailable in this environment.');
      return;
    }
    void lock.run(async () => {
      if (resetGen !== authGeneration || actorUid !== resetUid) return;
      const restored = await resetNotificationPreferences(resetUid);
      if (resetGen !== authGeneration || actorUid !== resetUid) return;
      prefs = restored;
      paintForm(prefs);
      await paintEligibility(resetUid, resetGen);
      setStatus('Defaults restored.');
      notify('Notification preferences reset to defaults.');
    });
  });

  enablePush?.addEventListener('click', () => {
    const enrollmentUid = actorUid;
    const enrollmentGen = authGeneration;
    if (!enrollmentUid || !operationalMutationsAllowed()) {
      notify('Push registration is unavailable in this environment.');
      return;
    }
    void lock.run(async () => {
      if (enrollmentGen !== authGeneration || actorUid !== enrollmentUid) return;
      const supported = await isWebPushSupported();
      if (enrollmentGen !== authGeneration || actorUid !== enrollmentUid) return;
      if (!supported) {
        notify('Web push is not supported in this browser.');
        return;
      }
      if (isIosHomeScreenRequired(navigator.userAgent, isStandaloneDisplay())) {
        notify('On iPhone or iPad, add 1907.fyi to your Home Screen before enabling push.');
        await refreshPushChrome();
        return;
      }
      const permission = await requestNotificationPermission();
      if (enrollmentGen !== authGeneration || actorUid !== enrollmentUid) return;
      if (permission !== 'granted') {
        notify('Notification permission was not granted.');
        await refreshPushChrome();
        return;
      }
      const token = await prepareSharedDeviceTokenForAccount(enrollmentUid);
      if (enrollmentGen !== authGeneration || actorUid !== enrollmentUid) return;
      if (!token) {
        notify(
          'Could not register this device for push. Sign in again after logout finishes cleaning up the previous account, or confirm the service worker is active.',
        );
        return;
      }
      const ownerGen = currentOwnerMutationGeneration();
      await upsertNotificationDevice({
        uid: enrollmentUid,
        token,
        enabled: true,
        ownerMutationGeneration: ownerGen,
      });
      if (enrollmentGen !== authGeneration || actorUid !== enrollmentUid) return;
      prefs = { ...prefs, pushOptIn: true };
      paintForm(prefs);
      await saveNotificationPreferences(enrollmentUid, prefs);
      if (enrollmentGen !== authGeneration || actorUid !== enrollmentUid) return;
      await paintDevices(enrollmentUid, enrollmentGen);
      await paintEligibility(enrollmentUid, enrollmentGen);
      notify('Push notifications enabled for this device.');
    });
  });

  disablePush?.addEventListener('click', () => {
    const disableUid = actorUid;
    const disableGen = authGeneration;
    if (!disableUid || !operationalMutationsAllowed()) {
      notify('Push changes are unavailable in this environment.');
      return;
    }
    void lock.run(async () => {
      if (disableGen !== authGeneration || actorUid !== disableUid) return;
      const token = await getFcmRegistrationToken().catch(() => null);
      if (disableGen !== authGeneration || actorUid !== disableUid) return;
      if (token) {
        try {
          const { removeNotificationDeviceByToken } = await import('../lib/firebase/notification-devices');
          await removeNotificationDeviceByToken(disableUid, token);
        } catch {
          // Device may already be gone.
        }
      }
      await revokeFcmRegistrationToken();
      if (disableGen !== authGeneration || actorUid !== disableUid) return;
      prefs = { ...prefs, pushOptIn: false };
      paintForm(prefs);
      await saveNotificationPreferences(disableUid, prefs);
      if (disableGen !== authGeneration || actorUid !== disableUid) return;
      resetMessagingClient();
      await paintDevices(disableUid, disableGen);
      await paintEligibility(disableUid, disableGen);
      notify('Push opt-in turned off for this account. Disable individual devices below if needed.');
    });
  });

  testPush?.addEventListener('click', () => {
    const testUid = actorUid;
    const testGen = authGeneration;
    if (!testUid) {
      setTestStatus('Sign in to send a test notification.');
      return;
    }
    void lock.run(async () => {
      if (testGen !== authGeneration || actorUid !== testUid) return;
      setTestStatus('Sending a genuine push request to this device…');
      const token = await getFcmRegistrationToken().catch(() => null);
      if (testGen !== authGeneration || actorUid !== testUid) return;
      if (!token) {
        setTestStatus('This device is not registered for push. Enable push on this device, then try again.');
        return;
      }
      const deviceId = await currentDeviceIdFromToken(token);
      const result = await sendCurrentDeviceTestNotification(deviceId);
      if (testGen !== authGeneration || actorUid !== testUid) return;
      setTestStatus(result.message);
      notify(result.message, result.accepted ? 'info' : 'error');
      await paintEligibility(testUid, testGen);
    });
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
    prefs = defaultNotificationPreferences();
    paintForm(prefs);
    if (devicesList) devicesList.replaceChildren();
    if (eligibility) eligibility.textContent = 'Checking whether this device is eligible for push…';
    if (accountState) accountState.textContent = 'Checking account preferences…';
    if (permissionState) permissionState.textContent = 'Checking browser permission…';
    if (deviceState) deviceState.textContent = 'Checking whether this device is registered…';
    setTestStatus('No test notification has been sent from this page yet.');

    if (!sessionUid) {
      actorUid = null;
      actorRole = null;
      paintAdminSection();
      setStatus('Sign in to manage notification preferences.');
      return;
    }

    actorUid = sessionUid;
    void (async () => {
      setStatus('Loading preferences…');
      try {
        const loaded = await getNotificationPreferences(sessionUid);
        if (expectedAuth !== authGeneration || expectedLoad !== loadGeneration || actorUid !== sessionUid) {
          return;
        }
        prefs = loaded;
        paintForm(prefs);
        await paintDevices(sessionUid, expectedAuth);
        if (expectedAuth !== authGeneration || expectedLoad !== loadGeneration || actorUid !== sessionUid) {
          return;
        }
        await paintEligibility(sessionUid, expectedAuth);
        if (expectedAuth !== authGeneration || expectedLoad !== loadGeneration || actorUid !== sessionUid) {
          return;
        }
        await refreshPushChrome();
        if (expectedAuth !== authGeneration || expectedLoad !== loadGeneration || actorUid !== sessionUid) {
          return;
        }
        setStatus('');
      } catch (error) {
        if (expectedAuth !== authGeneration || expectedLoad !== loadGeneration) return;
        setStatus(humanizeError(error));
      }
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
