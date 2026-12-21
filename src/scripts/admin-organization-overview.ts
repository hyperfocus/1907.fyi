import { configReadableGroupIds, coordinatorReviewGroupIds } from '../lib/organization/operations/admin-access';
import { grantCapabilityLabels } from '../lib/organization/operations/labels';
import {
  clearDerivedOrganizationText,
  controlBannerText,
  readStandingLabels,
  setOrganizationStatus,
  subscribeOrganizationPage,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function clearPrivateOverview(): void {
  clearDerivedOrganizationText();
  const summary = document.querySelector('[data-organization-access-summary]');
  const grantList = document.querySelector('[data-organization-grant-list]');
  if (summary) summary.textContent = '';
  if (grantList) grantList.replaceChildren();
  document.querySelectorAll('[data-org-admin-only], [data-org-interest-link]').forEach((node) => {
    if (node instanceof HTMLElement) node.hidden = true;
  });
}

/** Interest review for administrators and website coordinators; group links only with a config read. */
function applySectionLinks(state: OrganizationRuntimeState | null): void {
  const admin = state?.role === 'administrator';
  const now = Date.now();
  const interest = admin || (state ? coordinatorReviewGroupIds(state.grants, now).length > 0 : false);
  const config = admin || (state ? configReadableGroupIds(state.grants, now).length > 0 : true);
  document.querySelectorAll('[data-org-interest-link]').forEach((node) => {
    if (node instanceof HTMLElement) node.hidden = !interest;
  });
  document.querySelectorAll('[data-org-config-link]').forEach((node) => {
    if (node instanceof HTMLElement) node.hidden = !config;
  });
}

function render(state: OrganizationRuntimeState | null, meta?: { error?: string; pending?: boolean }): void {
  const status = el<HTMLElement>('organization-admin-status');
  const banner = el<HTMLElement>('organization-control-banner');
  const summary = document.querySelector('[data-organization-access-summary]');
  const grantList = document.querySelector('[data-organization-grant-list]');

  if (meta?.pending) {
    setOrganizationStatus(status, 'Checking organization access…');
    banner.hidden = true;
    clearPrivateOverview();
    return;
  }

  document.querySelectorAll('[data-org-admin-only]').forEach((node) => {
    if (!(node instanceof HTMLElement)) return;
    node.hidden = !(state?.role === 'administrator');
  });
  applySectionLinks(meta?.error ? null : state);

  if (meta?.error || !state) {
    clearPrivateOverview();
    setOrganizationStatus(status, meta?.error || 'Waiting for administrative access…', meta?.error ? 'error' : 'info');
    banner.hidden = true;
    if (summary) summary.textContent = meta?.error ? 'Organization access could not be loaded.' : 'Checking permissions…';
    return;
  }

  setOrganizationStatus(status, 'Organization administration ready.');
  banner.hidden = false;
  banner.textContent = controlBannerText(state);

  if (state.role === 'administrator') {
    if (summary) {
      summary.textContent = `Signed in as a website administrator. Standing definitions available: ${readStandingLabels().length}. Website roles do not verify Moose membership or lodge authority.`;
    }
    if (grantList) {
      grantList.replaceChildren();
      const item = document.createElement('li');
      item.textContent = 'Administrators may configure every group and Trustee settings when operations are enabled.';
      grantList.append(item);
    }
    return;
  }

  if (summary) {
    summary.textContent =
      state.grants.length === 0
        ? 'No active organization grants were found for this account.'
        : `This account has ${state.grants.length} active group grant${state.grants.length === 1 ? '' : 's'}. Capabilities apply only to those groups.`;
  }
  if (grantList) {
    grantList.replaceChildren();
    for (const grant of state.grants) {
      const item = document.createElement('li');
      const caps = grant.capabilities.map((cap) => grantCapabilityLabels[cap] ?? cap).join('; ');
      item.textContent = `${grant.groupId}: ${caps}`;
      grantList.append(item);
    }
  }
}

export function initOrganizationOverviewPage(): void {
  if (!document.querySelector('[data-organization-surface="overview"]')) return;
  subscribeOrganizationPage(render);
}
