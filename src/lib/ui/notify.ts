export type NotifyTone = 'success' | 'error' | 'info';

let region: HTMLElement | null = null;

function ensureRegion(): HTMLElement {
  if (region && document.body.contains(region)) return region;
  region = document.createElement('div');
  region.id = 'app-notifications';
  region.className = 'app-notifications';
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('aria-relevant', 'additions text');
  region.setAttribute('aria-atomic', 'false');
  document.body.appendChild(region);
  return region;
}

export function notify(message: string, tone: NotifyTone = 'info', options: { assertive?: boolean } = {}): void {
  const host = ensureRegion();
  host.setAttribute('aria-live', options.assertive || tone === 'error' ? 'assertive' : 'polite');

  const toast = document.createElement('div');
  toast.className = `app-toast app-toast-${tone}`;
  toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  toast.textContent = message;
  host.appendChild(toast);

  window.setTimeout(() => {
    toast.classList.add('app-toast-leaving');
    window.setTimeout(() => toast.remove(), 220);
  }, tone === 'error' ? 8000 : 4500);
}
