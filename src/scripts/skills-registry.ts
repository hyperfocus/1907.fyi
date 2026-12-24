import { organizationPersistenceAvailable } from '../lib/access';
import { getAuthSession, signInWithGoogle, subscribeToAuthSession } from '../lib/firebase/session';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { searchVolunteers, verifyRegistryScope, type DiscoveryCursor, type RegistrySearchScope } from '../lib/firebase/volunteer-invitations';
import { findVolunteersGroupIds } from '../lib/organization/operations/admin-access';
import { createAccountScope } from '../lib/ui/account-scope';
import { humanizeError } from '../lib/ui/errors';
import { opportunityStillInvitable, type DiscoveryFilters, type DiscoveryRow } from '../lib/volunteers/invitations';
import { availabilityLabels, categoryById, commitmentLabels, skillById, skillLevelLabels, type AvailabilityOption, type CommitmentOption, type SkillLevel } from '../lib/volunteers/skills';
import { h } from './volunteer-ui';

const root = document.querySelector<HTMLElement>('[data-skills-registry]');
if (root && isFirebaseConfigured()) init(root);

function init(root: HTMLElement) {
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const status = q('[data-registry-status]');
  const ready = q('[data-registry-ready]');
  const login = q<HTMLButtonElement>('[data-registry-login]');
  const retry = q<HTMLButtonElement>('[data-registry-retry]');
  const form = q<HTMLFormElement>('[data-registry-form]');
  const group = q<HTMLSelectElement>('[data-registry-group]');
  const search = q<HTMLButtonElement>('[data-registry-search]');
  const more = q<HTMLButtonElement>('[data-registry-more]');
  const results = q('[data-registry-results]');
  const resultStatus = q('[data-registry-results-status]');
  const manage = q('[data-registry-manage]');
  const dates = q('[data-registry-dates]');
  const names = JSON.parse(document.getElementById('registry-group-names')?.textContent || '{}') as Record<string, string>;
  const account = createAccountScope({
    login: { button: login, busy: 'Signing in…' },
    retry: { button: retry, busy: 'Checking…' },
  });
  let generation = 0;
  let cursor: DiscoveryCursor = null;
  let checked = 0;
  let accessRole: string | null | undefined;
  let verifying = false;
  let searching = false;
  let allowedGroups: string[] = [];
  const clear = () => {
    generation += 1;
    cursor = null;
    checked = 0;
    results.replaceChildren();
    dates.replaceChildren();
    resultStatus.textContent = '';
    more.hidden = true;
    more.disabled = false;
    search.disabled = false;
    searching = false;
  };
  const reset = () => {
    clear();
    group.replaceChildren();
    form.reset();
    ready.hidden = true;
    login.hidden = true;
    retry.hidden = true;
    manage.hidden = true;
    allowedGroups = [];
  };
  const reject = (message: string) => {
    reset();
    status.textContent = message;
    retry.hidden = false;
  };
  const text = (data: FormData, key: string) => String(data.get(key) ?? '');
  const currentScope = (): RegistrySearchScope => ({
    id: null,
    groupId: group.value || null,
    serviceScope: form.elements.namedItem('serviceScope') instanceof HTMLSelectElement
      && (form.elements.namedItem('serviceScope') as HTMLSelectElement).value === 'community' ? 'community' : 'lodge',
  });
  const readFilters = (): DiscoveryFilters => {
    const data = new FormData(form);
    const skill = text(data, 'skill') || null;
    const availability = text(data, 'availability');
    const commitment = text(data, 'commitment');
    const activity = text(data, 'activity');
    return {
      skill, minLevel: skill ? (text(data, 'level') || null) as SkillLevel | null : null,
      availability: availability ? [availability as AvailabilityOption] : [],
      commitments: commitment ? [commitment as CommitmentOption] : [],
      activities: activity ? [activity] : [],
    };
  };
  const selectedScopeAllowed = () =>
    getAuthSession().role === 'administrator'
      ? group.value === ''
      : allowedGroups.includes(group.value);
  const stillCurrent = (epoch: number, uid: string, gen: number) => account.current(epoch, uid) && generation === gen;
  const labelFor = (id: string) => names[id] || id.replaceAll('-', ' ');
  const getGroups = async (uid: string) => {
    if (getAuthSession().role === 'administrator') return [''];
    const { organizationClientDb, listOwnGrantsFromServer } = await import('../lib/firebase/organization');
    return findVolunteersGroupIds((await listOwnGrantsFromServer(organizationClientDb(), uid)).items, Date.now());
  };
  async function loadAccess() {
    const uid = account.uid;
    const epoch = account.epoch;
    reset();
    const gen = generation;
    if (!uid) return;
    status.textContent = 'Checking registry access…';
    if (!organizationPersistenceAvailable()) {
      reject('Organization tools are disabled in this build.');
      return;
    }
    if (!operationalMutationsAllowed()) {
      reject('Registry searches are disabled in previews. Use the live site or local test emulators.');
      return;
    }
    try {
      const groups = await getGroups(uid);
      if (!stillCurrent(epoch, uid, gen)) return;
      if (!groups.length) {
        reject('Registry access requires a website administrator account or current find volunteers access for a group.');
        return;
      }
      allowedGroups = groups;
      group.replaceChildren(...groups.map(id => {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = id ? labelFor(id) : 'Lodge-wide (website administrator)';
        return option;
      }));
      await verifyRegistryScope(uid, currentScope());
      if (!stillCurrent(epoch, uid, gen)) return;
      ready.hidden = false;
      manage.hidden = getAuthSession().role !== 'administrator';
      status.textContent = '';
    } catch (error) {
      if (stillCurrent(epoch, uid, gen)) reject(`Registry access could not be confirmed (${humanizeError(error)}). If you are authorized, check that organization operations are enabled.`);
    }
  }
  function resultCard(row: DiscoveryRow) {
    const li = h('li', 'rounded-xl border border-line bg-cream p-4 dark:border-line-dark dark:bg-night-2');
    li.append(h('h3', 'font-bold text-lg', row.displayName + (row.uid === account.uid ? ' (you)' : '')));
    const skills = Object.entries(row.skills).map(([id, level]) => (skillById(id)?.label ?? id) + ' · ' + (skillLevelLabels[level] ?? 'Not stated'));
    li.append(h('p', 'mt-2 text-sm', 'Skills: ' + (skills.join('; ') || 'No listed skills')));
    const interests = row.activities.map(id => categoryById(id)?.label ?? id);
    li.append(h('p', 'mt-1 text-sm', 'Interests: ' + (interests.join(', ') || 'Not stated')));
    li.append(h('p', 'mt-1 text-sm', 'Availability: ' + (row.availability.map(id => availabilityLabels[id]).filter(Boolean).join(', ') || 'Not stated')));
    li.append(h('p', 'mt-1 text-sm', 'Commitment: ' + (row.commitments.map(id => commitmentLabels[id]).filter(Boolean).join(', ') || 'Not stated')));
    return li;
  }
  async function runSearch(append: boolean) {
    const uid = account.uid;
    const epoch = account.epoch;
    if (!uid || ready.hidden || searching || !selectedScopeAllowed()) return;
    if (!append) clear();
    const gen = generation;
    searching = true;
    search.disabled = true;
    more.disabled = true;
    resultStatus.textContent = 'Searching…';
    try {
      const requested = currentScope();
      const page = await searchVolunteers(uid, requested, readFilters(), append ? cursor : null);
      if (!stillCurrent(epoch, uid, gen)) return;
      await verifyRegistryScope(uid, requested);
      if (!stillCurrent(epoch, uid, gen)) return;
      checked += page.checked;
      cursor = page.nextCursor;
      results.append(...page.rows.map(resultCard));
      resultStatus.textContent = `${results.childElementCount} matching member(s) from ${checked} profiles checked.` +
        (cursor ? ' More profiles may match. Choose Look further to continue.' : ' Search complete.');
      more.hidden = !cursor;
      if (!append) {
        const { listPublicVolunteerOpportunities, listGroupVolunteerOpportunities } = await import('../lib/firebase/volunteer-opportunities');
        const opportunities = await (requested.groupId
          ? listGroupVolunteerOpportunities(requested.groupId)
          : listPublicVolunteerOpportunities()).catch(() => []);
        if (!stillCurrent(epoch, uid, gen)) return;
        dates.replaceChildren(...opportunities.filter(item => item.groupId && (item.serviceScope === 'community' ? 'community' : 'lodge') === requested.serviceScope
          && opportunityStillInvitable(item, Date.now())).map(item => {
          const link = h('a', 'font-bold underline underline-offset-4', item.title);
          link.href = `/account/find-volunteers/?id=${encodeURIComponent(item.id)}`;
          const li = h('li');
          li.append(link);
          return li;
        }));
      }
    } catch (error) {
      if (stillCurrent(epoch, uid, gen)) reject(`Search could not be completed (${humanizeError(error)}). Results were cleared.`);
    } finally {
      if (stillCurrent(epoch, uid, gen)) {
        searching = false;
        search.disabled = false;
        more.disabled = false;
      }
    }
  }
  // Recheck the actual rules, including grant expiration and the operations switch.
  async function recheck() {
    if (ready.hidden || verifying || searching || document.hidden || !account.uid || !results.childElementCount) return;
    const uid = account.uid;
    const epoch = account.epoch;
    const gen = generation;
    verifying = true;
    try {
      await verifyRegistryScope(uid, currentScope());
    } catch {
      if (stillCurrent(epoch, uid, gen)) reject('Registry access could not be confirmed. Search results were cleared.');
    } finally {
      verifying = false;
    }
  }
  login.addEventListener('click', () => void account.action('login')?.run(async () => {
    try { await signInWithGoogle(); } catch (error) { status.textContent = humanizeError(error); }
  }));
  retry.addEventListener('click', () => void account.action('retry')?.run(loadAccess));
  form.addEventListener('submit', (event) => { event.preventDefault(); void runSearch(false); });
  form.addEventListener('change', () => clear());
  more.addEventListener('click', () => void runSearch(true));
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); else if (ready.hidden && account.uid) void loadAccess(); else void recheck(); });
  window.addEventListener('focus', () => void recheck());
  window.addEventListener('offline', () => reject('You are offline. Search results were cleared.'));
  window.addEventListener('online', () => void loadAccess());
  setInterval(() => void recheck(), 15_000);
  subscribeToAuthSession(session => {
    const changed = account.update(session);
    if (!changed && account.uid && accessRole === session.role) return;
    accessRole = session.role;
    reset();
    if (account.uid) void loadAccess();
    else {
      status.textContent = session.status === 'initializing' ? 'Checking your account…' : 'Sign in to check registry access.';
      login.hidden = session.status === 'initializing';
    }
  });
}
