import { standingCommitteeIds, type StandingCommitteeId } from '../types';
import type { OrganizationGroupRecord } from './types';

/**
 * Merge the eleven static standing committee definitions with optional local Firestore overlays.
 * Standing rows always appear for authorized administrators, even when no overlay exists yet.
 * Grant holders only receive the standing or local rows their grants permit.
 */

export interface StandingCommitteeLabel {
  id: StandingCommitteeId;
  name: string;
}

export interface OrganizationDirectoryRow {
  groupId: string;
  source: 'standing-definition' | 'local-record' | 'standing-overlay';
  name: string;
  classification: OrganizationGroupRecord['classification'] | 'standing-committee';
  recognition: OrganizationGroupRecord['recognition'] | 'established-by-general-laws';
  operatingStatus: OrganizationGroupRecord['operatingStatus'] | 'active' | 'unconfigured';
  recruitmentStatus: OrganizationGroupRecord['recruitment']['status'] | 'not-configured';
  verificationStatus: OrganizationGroupRecord['verificationStatus'] | 'unverified';
  publication: OrganizationGroupRecord['publication'] | 'private';
  hasLocalConfiguration: boolean;
  localSummary: string | null;
  version: number | null;
  record: (OrganizationGroupRecord & { id: string }) | null;
}

export function standingDirectoryRows(
  labels: readonly StandingCommitteeLabel[],
  overlays: ReadonlyMap<string, OrganizationGroupRecord & { id: string }>,
  allowedGroupIds: ReadonlySet<string> | null,
): OrganizationDirectoryRow[] {
  const byOrder = new Map(labels.map((label, index) => [label.id, { label, index }]));
  const rows: OrganizationDirectoryRow[] = [];

  for (const id of standingCommitteeIds) {
    if (allowedGroupIds && !allowedGroupIds.has(id)) continue;
    const meta = byOrder.get(id);
    const name = meta?.label.name ?? id;
    const record = overlays.get(id) ?? null;
    rows.push({
      groupId: id,
      source: record ? 'standing-overlay' : 'standing-definition',
      name,
      classification: 'standing-committee',
      recognition: 'established-by-general-laws',
      operatingStatus: record?.operatingStatus ?? 'unconfigured',
      recruitmentStatus: record?.recruitment.status ?? 'not-configured',
      verificationStatus: record?.verificationStatus ?? 'unverified',
      publication: record?.publication ?? 'private',
      hasLocalConfiguration: Boolean(record),
      localSummary: record?.localSummary ?? null,
      version: record?.version ?? null,
      record,
    });
  }

  rows.sort((a, b) => {
    const ai = byOrder.get(a.groupId as StandingCommitteeId)?.index ?? 999;
    const bi = byOrder.get(b.groupId as StandingCommitteeId)?.index ?? 999;
    return ai - bi;
  });
  return rows;
}

export function localDirectoryRows(
  records: readonly (OrganizationGroupRecord & { id: string })[],
  allowedGroupIds: ReadonlySet<string> | null,
): OrganizationDirectoryRow[] {
  return records
    .filter((record) => record.classification !== 'standing-committee')
    .filter((record) => !allowedGroupIds || allowedGroupIds.has(record.groupId))
    .map((record) => ({
      groupId: record.groupId,
      source: 'local-record' as const,
      name: record.name ?? record.groupId,
      classification: record.classification,
      recognition: record.recognition,
      operatingStatus: record.operatingStatus,
      recruitmentStatus: record.recruitment.status,
      verificationStatus: record.verificationStatus,
      publication: record.publication,
      hasLocalConfiguration: true,
      localSummary: record.localSummary,
      version: record.version,
      record,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function emptyStandingOverlay(groupId: StandingCommitteeId): Omit<
  OrganizationGroupRecord,
  'version' | 'lastAuditId' | 'createdAt' | 'updatedAt' | 'verifiedVersion' | 'approvedVersion'
> {
  return {
    groupId,
    classification: 'standing-committee',
    name: null,
    localSummary: null,
    recognition: 'established-by-general-laws',
    operatingStatus: 'active',
    recruitment: { status: 'not-configured', modes: [], opensOn: null, closesOn: null },
    verificationStatus: 'unverified',
    verifiedDate: null,
    evidenceId: null,
    reviewBy: null,
    publication: 'private',
  };
}
