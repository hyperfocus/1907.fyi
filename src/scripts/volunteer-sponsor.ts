import { getPublicGroup, organizationClientDb } from '../lib/firebase/organization';
import { groupProfileHref } from '../lib/organization/operations/interest';
import { isLocalGroupId, isStandingGroupId } from '../lib/organization/operations/types';

export interface SponsorLink {
  name: string;
  href: string;
}

let standingNames: Map<string, string> | null = null;

/** Standing committee names embedded by the page as `#organization-standing-labels`. */
function standingName(groupId: string): string | null {
  if (!standingNames) {
    standingNames = new Map();
    const node = document.getElementById('organization-standing-labels');
    if (node instanceof HTMLScriptElement && node.textContent) {
      try {
        const parsed = JSON.parse(node.textContent) as { id: string; name: string }[];
        if (Array.isArray(parsed)) for (const item of parsed) standingNames.set(item.id, item.name);
      } catch {
        // Without labels, standing sponsors are simply not shown.
      }
    }
  }
  return standingNames.get(groupId) ?? null;
}

const cache = new Map<string, Promise<SponsorLink | null>>();

/**
 * The public name and profile link of an opportunity's sponsor. A local group is shown only while
 * it has a current public profile; otherwise nothing is shown, never a private record.
 */
export function resolveSponsor(groupId: string | null | undefined): Promise<SponsorLink | null> {
  if (!groupId) return Promise.resolve(null);
  const cached = cache.get(groupId);
  if (cached) return cached;
  let pending: Promise<SponsorLink | null>;
  if (isStandingGroupId(groupId)) {
    const name = standingName(groupId);
    pending = Promise.resolve(name ? { name, href: groupProfileHref(groupId) } : null);
  } else if (isLocalGroupId(groupId)) {
    pending = getPublicGroup(organizationClientDb(), groupId)
      .then((group) => (group?.name ? { name: group.name, href: groupProfileHref(groupId) } : null))
      .catch(() => null);
  } else {
    pending = Promise.resolve(null);
  }
  cache.set(groupId, pending);
  return pending;
}
