const DISMISS_KEY = '1907-install-banner-dismissed';
const DISMISS_MS = 1000 * 60 * 60 * 24 * 30;

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

function isStandalone(): boolean {
  if (window.matchMedia('(display-mode: standalone)').matches) return true;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return Boolean(nav.standalone);
}

function isIos(): boolean {
  const ua = window.navigator.userAgent;
  const iOS = /iPad|iPhone|iPod/.test(ua);
  const iPadOs = window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1;
  return iOS || iPadOs;
}

function dismissedRecently(): boolean {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const at = Number(raw);
    if (!Number.isFinite(at)) return false;
    return Date.now() - at < DISMISS_MS;
  } catch {
    return false;
  }
}

function dismiss(): void {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    // Ignore quota / private-mode failures.
  }
}

function hideBanner(banner: HTMLElement): void {
  banner.hidden = true;
}

export function initInstallBanner(): void {
  const banner = document.getElementById('install-banner');
  if (!(banner instanceof HTMLElement)) return;

  const hidePermanently = () => {
    hideBanner(banner);
    dismiss();
  };

  if (isStandalone()) {
    hidePermanently();
    return;
  }
  if (dismissedRecently()) return;

  const androidPanel = banner.querySelector('[data-install-android]');
  const iosPanel = banner.querySelector('[data-install-ios]');
  const installButton = banner.querySelector('[data-install-prompt]');
  const dismissButtons = banner.querySelectorAll('[data-install-dismiss]');

  let deferred: BeforeInstallPromptEvent | null = null;
  let closed = false;

  const show = (mode: 'android' | 'ios') => {
    if (closed || isStandalone() || dismissedRecently()) return;
    banner.hidden = false;
    if (androidPanel instanceof HTMLElement) androidPanel.hidden = mode !== 'android';
    if (iosPanel instanceof HTMLElement) iosPanel.hidden = mode !== 'ios';
    if (installButton instanceof HTMLElement) installButton.hidden = mode !== 'android';
  };

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    if (closed || isStandalone()) return;
    deferred = event as BeforeInstallPromptEvent;
    show('android');
  });

  window.addEventListener('appinstalled', () => {
    deferred = null;
    closed = true;
    hidePermanently();
  });

  window.matchMedia('(display-mode: standalone)').addEventListener('change', (event) => {
    if (event.matches) {
      closed = true;
      hidePermanently();
    }
  });

  if (isIos() && !isStandalone()) {
    show('ios');
  }

  installButton?.addEventListener('click', () => {
    if (!deferred) return;
    const promptEvent = deferred;
    void promptEvent
      .prompt()
      .then(() => promptEvent.userChoice)
      .then((choice) => {
        deferred = null;
        if (choice.outcome === 'accepted') {
          closed = true;
          hidePermanently();
          return;
        }
        // User rejected the native prompt; keep the soft dismiss so we do not nag immediately.
        closed = true;
        hideBanner(banner);
        dismiss();
      })
      .catch(() => {
        deferred = null;
      });
  });

  dismissButtons.forEach((button) => {
    button.addEventListener('click', () => {
      closed = true;
      hideBanner(banner);
      dismiss();
    });
  });
}
