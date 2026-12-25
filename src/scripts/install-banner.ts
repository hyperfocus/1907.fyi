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

/** Android is the only platform where the automatic banner is offered. iPhone, iPad and desktop never see it. */
export function isAndroidBrowser(userAgent = window.navigator.userAgent): boolean {
  return /Android/i.test(userAgent);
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
  // The banner is rendered only on the homepage. Other pages keep the Install page in navigation.
  if (location.pathname !== '/') return;

  const hidePermanently = () => {
    hideBanner(banner);
    dismiss();
  };

  if (isStandalone()) {
    hidePermanently();
    return;
  }
  if (dismissedRecently() || !isAndroidBrowser()) return;

  const installButton = banner.querySelector('[data-install-prompt]');
  const dismissButtons = banner.querySelectorAll('[data-install-dismiss]');

  let deferred: BeforeInstallPromptEvent | null = null;
  let closed = false;

  const show = () => {
    if (closed || isStandalone() || dismissedRecently() || !deferred) return;
    banner.hidden = false;
    if (installButton instanceof HTMLElement) installButton.hidden = false;
  };

  // Shown only after the browser offers a native install prompt. No prompt, no banner.
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    if (closed || isStandalone()) return;
    deferred = event as BeforeInstallPromptEvent;
    show();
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
