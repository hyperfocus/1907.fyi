import { expect, test, type Locator, type Page } from '@playwright/test';
import { fingerprintToken } from '../../src/lib/notifications/devices';
import { BROWSER_EMULATOR_PROJECT_ID } from '../../scripts/emulator-browser-env.mjs';

const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const SETTINGS = '/account/notifications/settings/';
const CLEAR = 'rgba(0, 0, 0, 0)';

const ANDROID =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

const views = [
  { name: 'phone light', width: 390, height: 844, scheme: 'light' },
  { name: 'phone dark', width: 390, height: 844, scheme: 'dark' },
  { name: 'desktop light', width: 1280, height: 900, scheme: 'light' },
  { name: 'desktop dark', width: 1280, height: 900, scheme: 'dark' },
] as const;

async function look(button: Locator) {
  return button.evaluate((node) => {
    const style = getComputedStyle(node);
    const parse = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const channel = (value: number) => {
      const next = value / 255;
      return next <= 0.03928 ? next / 12.92 : ((next + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (value: string) => {
      const [r = 0, g = 0, b = 0] = parse(value);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const [hi, lo] = [luminance(style.color), luminance(style.backgroundColor)].sort((x, y) => y - x) as [number, number];
    const box = node.getBoundingClientRect();
    return {
      background: style.backgroundColor,
      border: style.borderTopColor,
      borderStyle: style.borderTopStyle,
      borderWidth: parseFloat(style.borderTopWidth),
      radius: style.borderTopLeftRadius,
      page: getComputedStyle(document.body).backgroundColor,
      contrast: (hi + 0.05) / (lo + 0.05),
      width: box.width,
      height: box.height,
    };
  });
}

async function setTheme(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
}

async function signIn(page: Page, email: string): Promise<string> {
  await page.goto('/account/');
  await page.waitForFunction(() => Boolean(window.__1907TestAuth) && window.__1907AuthSession?.status === 'ready');
  await page.evaluate(async (address) => {
    await window.__1907TestAuth!.signInWithEmulatorGoogle(address, 'Button Tester');
  }, email);
  await expect(page.locator('#main [data-account-signed-in]')).toBeVisible();
  return page.evaluate(() => window.__1907TestAuth!.getAuthSession().user!.uid);
}

async function seedDevice(uid: string, token: string, platform: string, userAgent: string): Promise<string> {
  const fingerprint = await fingerprintToken(token);
  const id = fingerprint.slice(0, 40);
  const now = { timestampValue: new Date().toISOString() };
  const response = await fetch(
    `http://${FIRESTORE_HOST}/v1/projects/${BROWSER_EMULATOR_PROJECT_ID}/databases/(default)/documents/users/${uid}/notificationDevices/${id}`,
    {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          tokenFingerprint: { stringValue: fingerprint },
          token: { stringValue: token },
          deliveryAuth: { stringValue: 'a'.repeat(64) },
          enabled: { booleanValue: true },
          label: { stringValue: 'This browser' },
          userAgent: { stringValue: userAgent },
          platform: { stringValue: platform },
          createdAt: now,
          updatedAt: now,
          lastSeenAt: now,
        },
      }),
    },
  );
  if (!response.ok) throw new Error(`Device seed failed: ${await response.text()}`);
  return fingerprint;
}

async function setPermission(page: Page, permission: NotificationPermission) {
  await page.addInitScript((value) => {
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => value });
  }, permission);
}

/** Answers the browser's push subscription and Google's registration calls, so the page's own code gets `token`. */
async function answerRegistration(page: Page, token: string) {
  await setPermission(page, 'granted');
  await page.addInitScript(() => {
    const subscription = {
      endpoint: 'https://push.example.test/device',
      options: {},
      getKey: () => new Uint8Array(65).buffer,
      unsubscribe: async () => true,
    };
    PushManager.prototype.getSubscription = async () => subscription as unknown as PushSubscription;
    PushManager.prototype.subscribe = async () => subscription as unknown as PushSubscription;
  });
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
  await page.route('https://firebaseinstallations.googleapis.com/**', (route) =>
    route.fulfill({
      headers,
      json: {
        name: 'demo',
        fid: 'cdemoInstallation00000',
        refreshToken: 'demo-refresh',
        authToken: { token: 'demo-auth', expiresIn: '604800s' },
      },
    }),
  );
  await page.route('https://fcmregistrations.googleapis.com/**', (route) => route.fulfill({ headers, json: { token } }));
}

test.describe('Button appearance', () => {
  for (const view of views) {
    test(`shared buttons look like buttons: ${view.name}`, async ({ page }) => {
      await page.setViewportSize({ width: view.width, height: view.height });
      await setTheme(page, view.scheme);
      for (const path of ['/', '/404.html', '/learn/', '/resources/', '/calendar/', '/account/', '/volunteer/', SETTINGS]) {
        await page.goto(path);
        const buttons = page.locator('#main .btn:visible');
        for (const button of await buttons.all()) {
          const seen = await look(button);
          const label = `${path} ${(await button.textContent())?.trim()}`;
          expect(seen.background, label).not.toBe(CLEAR);
          expect(seen.border, label).not.toBe(CLEAR);
          expect(seen.borderWidth, label).toBeGreaterThanOrEqual(2);
          expect(seen.contrast, label).toBeGreaterThanOrEqual(4.5);
          expect(seen.height, label).toBeGreaterThanOrEqual(44);
          expect(seen.width, label).toBeGreaterThanOrEqual(44);
        }
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
        expect(fits, `${path} has no sideways scroll`).toBe(true);
      }
    });
  }

  for (const scheme of ['light', 'dark'] as const) {
    test(`a primary button stays filled and readable on hover and focus: ${scheme}`, async ({ page }) => {
      await setTheme(page, scheme);
      await page.goto('/404.html');
      const button = page.locator('#main .btn-primary');
      const rest = await look(button);
      expect(rest.background).not.toBe(rest.page);
      await button.hover();
      const hovered = await look(button);
      expect(hovered.background).not.toBe(rest.background);
      expect(hovered.contrast).toBeGreaterThanOrEqual(4.5);
      await page.mouse.move(0, 0);
      await page.keyboard.press('Tab');
      await button.focus();
      const outline = await button.evaluate((node) => getComputedStyle(node).outlineStyle);
      expect(outline).toBe('solid');
    });
  }
});

test.describe('Notification settings', () => {
  for (const view of views) {
    test(`preferences save with immediate confirmation: ${view.name}`, async ({ page }) => {
      await page.setViewportSize({ width: view.width, height: view.height });
      await setTheme(page, view.scheme);
      await signIn(page, `buttons-${view.name.replace(' ', '-')}@example.com`);
      await page.goto(SETTINGS);
      const save = page.locator('[data-notification-prefs-save]');
      await expect(save).toBeEnabled();
      const seen = await look(save);
      expect(seen.background).not.toBe(CLEAR);
      expect(seen.background).not.toBe(seen.page);
      expect(seen.borderStyle).toBe('solid');

      await page.locator('[name="cat-importantAnnouncements-enabled"]').uncheck();
      await expect(page.locator('[data-notification-save-status]')).toHaveText('You have unsaved changes.');
      await save.click();
      await expect(page.locator('[data-notification-save-status]')).toContainText('Preferences saved.');
      await expect(save).toHaveClass(/is-success/);
      await expect(save).not.toHaveClass(/is-success/);
      await expect(save).toBeEnabled();
    });
  }

  test('disabled actions say why, and look disabled', async ({ page }) => {
    await page.goto(SETTINGS);
    await expect(page.locator('[data-notification-prefs-save]')).toBeDisabled();
    await expect(page.locator('[data-notification-save-status]')).toHaveText('Sign in to change these settings.');
    for (const action of ['enable', 'test', 'disable']) {
      await expect(page.locator(`[data-notification-${action}-reason]`)).toHaveText('Sign in to change these settings.');
    }

    await setPermission(page, 'denied');
    await signIn(page, 'buttons-disabled@example.com');
    await page.goto(SETTINGS);
    const enable = page.locator('[data-notification-enable-push]');
    await expect(page.locator('[data-notification-enable-reason]')).toContainText('blocked in this browser');
    await expect(page.locator('[data-notification-test-reason]')).toContainText('blocked in this browser');
    await expect(page.locator('[data-notification-device-headline]')).toContainText('cannot receive push notifications yet');
    await expect(enable).toBeDisabled();
    expect((await look(enable)).borderStyle).toBe('dashed');
  });

  test('a registered device becomes eligible, and a test result does not claim delivery', async ({ page }) => {
    const uid = await signIn(page, 'buttons-registered@example.com');
    await seedDevice(uid, 'registered-token-for-browser-test', 'android', ANDROID);
    await answerRegistration(page, 'registered-token-for-browser-test');
    await page.route('**/notifications/v1/test-push/', (route) =>
      route.fulfill({ json: { ok: true, accepted: true, inboxWritten: true, message: 'accepted' } }),
    );
    await page.goto(SETTINGS);

    const headline = page.locator('[data-notification-device-headline]');
    const send = page.locator('[data-notification-test-push]');
    await expect(headline).toContainText('account settings are stopping push');
    await expect(page.locator('[data-notification-devices] li')).toContainText('This browser');
    await expect(send).toBeDisabled();

    await page.locator('[name="pushOptIn"]').check();
    await page.locator('[data-notification-prefs-save]').click();
    await expect(headline).toHaveText('This device is registered and eligible for push notifications.');
    await expect(page.locator('[data-notification-enable-reason]')).toHaveText('This device is already registered.');

    await send.click();
    const result = page.locator('[data-notification-test-status]');
    await expect(result).toContainText('Sent to the push service');
    await expect(result).toContainText('does not confirm that it reached this device');

    await page.getByRole('button', { name: 'Turn off Chrome on Android (this browser)' }).click();
    await expect(headline).toHaveText('This device is registered but turned off.');
    await expect(send).toBeDisabled();
  });

  test('a failed registration lookup is not reported as unregistered', async ({ page }) => {
    await signIn(page, 'buttons-lookup@example.com');
    await answerRegistration(page, 'unused');
    await page.route('https://fcmregistrations.googleapis.com/**', (route) => route.abort());
    await page.goto(SETTINGS);
    await expect(page.locator('[data-notification-device-headline]')).toHaveText(
      'This device’s registration could not be checked.',
    );
    await expect(page.locator('[data-notification-test-push]')).toBeDisabled();
    await expect(page.locator('[data-notification-enable-push]')).toBeEnabled();
  });

  test('names each device and marks only the current one', async ({ page }) => {
    const uid = await signIn(page, 'buttons-devices@example.com');
    const android = await seedDevice(uid, 'android-token-for-browser-test', 'android', ANDROID);
    await seedDevice(uid, 'windows-token-for-browser-test', 'windows', WINDOWS);

    await page.goto(SETTINGS);
    const rows = page.locator('[data-notification-devices] li');
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Chrome on Android' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Chrome on Windows' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'This browser' })).toHaveCount(0);

    await page.evaluate(
      ({ owner, tokenFingerprint }) =>
        localStorage.setItem('1907.fyi:push-token-owner', JSON.stringify({ uid: owner, tokenFingerprint })),
      { owner: uid, tokenFingerprint: android },
    );
    await page.reload();
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'This browser' })).toHaveCount(1);
    await expect(rows.first()).toContainText('Chrome on Android');
    await expect(rows.first()).toContainText('This browser');

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Remove Chrome on Windows' }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Chrome on Android');
  });
});
