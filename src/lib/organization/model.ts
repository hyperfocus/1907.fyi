import { getCollection } from 'astro:content';
import { isVisible } from '../publish';
import type { CommitteeData, OrganizationRelationship, OrganizationRole } from '../schemas';
import { buildOrganization, committeeHref, isStandingCommitteeId, type CommitteeItem, type OrganizationModel } from './graph';

export * from './graph';

/** Published committee profiles in display order. Drafts appear only in development. */
export async function getCommittees(): Promise<CommitteeItem[]> {
  const entries = (await getCollection('committees')) as { id: string; data: CommitteeData }[];
  return entries
    .filter((entry) => isVisible(entry.data.draft, import.meta.env.PROD))
    .map((entry) => {
      if (!isStandingCommitteeId(entry.id)) {
        throw new Error(`Committee file "${entry.id}" is not a General Laws §35.5 committee id.`);
      }
      return { id: entry.id, href: committeeHref(entry.id), data: entry.data };
    })
    .sort((a, b) => a.data.order - b.data.order);
}

export async function getCommittee(id: string | undefined): Promise<CommitteeItem | undefined> {
  if (!id) return undefined;
  return (await getCommittees()).find((item) => item.id === id);
}

export async function getOrganization(): Promise<OrganizationModel> {
  const [roleEntries, relationEntries, committees] = (await Promise.all([
    getCollection('organizationRoles'),
    getCollection('organizationRelationships'),
    getCommittees(),
  ])) as [{ data: OrganizationRole }[], { data: OrganizationRelationship }[], CommitteeItem[]];
  return buildOrganization(
    roleEntries.map(({ data }) => data),
    relationEntries.map(({ data }) => data),
    committees,
  );
}
