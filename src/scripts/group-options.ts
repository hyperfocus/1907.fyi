import { listPublicGroups, organizationClientDb } from '../lib/firebase/organization';

export interface GroupOption {
  id: string;
  name: string;
}

/** Standing committee names embedded by the page as `#organization-standing-labels`. */
function readStandingLabels(): GroupOption[] {
  const node = document.getElementById('organization-standing-labels');
  if (!(node instanceof HTMLScriptElement) || !node.textContent) return [];
  try {
    const parsed = JSON.parse(node.textContent) as GroupOption[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Local groups with a current public profile, loaded once per page. Standing committees are built in. */
let localGroups: GroupOption[] = [];
let localGroupsLoad: Promise<void> | null = null;

/**
 * Fills a committee or group picker: None, the standing committees, then local groups with a current
 * public profile. A saved id that is no longer listed stays selectable so an edit can keep it.
 */
export function paintGroupOptions(select: HTMLSelectElement, selected: string): void {
  const options = [...readStandingLabels(), ...localGroups];
  select.replaceChildren(new Option('None', ''));
  for (const option of options) select.appendChild(new Option(option.name, option.id));
  if (selected && !options.some((option) => option.id === selected)) {
    select.appendChild(new Option(`${selected} (no current public profile; kept as saved)`, selected));
  }
  select.value = selected;
}

/** Loads local groups once, then repaints each picker with its current choice. */
export function loadLocalGroupOptions(...selects: HTMLSelectElement[]): Promise<void> {
  localGroupsLoad ??= listPublicGroups(organizationClientDb())
    .then((groups) => {
      localGroups = groups
        .filter((group) => group.groupId.startsWith('local-'))
        .map((group) => ({ id: group.groupId, name: group.name || group.groupId }))
        .sort((a, b) => a.name.localeCompare(b.name));
    })
    .catch(() => {
      // Standing committees remain available; local groups need a readable public profile.
    });
  return localGroupsLoad.then(() => {
    for (const select of selects) paintGroupOptions(select, select.value);
  });
}
