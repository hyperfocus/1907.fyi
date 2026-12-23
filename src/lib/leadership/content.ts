import { getCollection } from 'astro:content';
import type { z } from 'astro/zod';
import type { leadershipRoleSchema, leadershipRosterSchema } from '../schemas';
import { emptyBio, leaderBioFields, leaderSlots, type LeaderBio, type LeaderSlot } from './model';

export type LeadershipRole = z.infer<typeof leadershipRoleSchema>;
export type LeadershipRosterEntry = z.infer<typeof leadershipRosterSchema>;

export interface StaticLeader extends LeaderBio {
  slot: LeaderSlot;
  displayName: string;
}

/** Directory roles in display order. */
export async function getLeadershipRoles(): Promise<LeadershipRole[]> {
  const entries = (await getCollection('leadershipRoles')) as { id: string; data: LeadershipRole }[];
  const roles = entries.map((entry) => entry.data);
  const seats = roles.flatMap((role) => role.seats);
  const missing = leaderSlots.filter((slot) => !seats.includes(slot));
  if (missing.length || new Set(seats).size !== seats.length) {
    throw new Error(`leadership.yaml must list each directory seat exactly once; check ${missing.join(', ') || 'duplicates'}.`);
  }
  return roles;
}

/** The reviewed static roster, keyed by seat. */
export async function getStaticRoster(): Promise<Map<LeaderSlot, StaticLeader>> {
  const entries = (await getCollection('leadershipRoster')) as { id: string; data: LeadershipRosterEntry }[];
  const roster = new Map<LeaderSlot, StaticLeader>();
  for (const { data } of entries) {
    const bio = emptyBio();
    for (const field of leaderBioFields) bio[field] = data[field] ?? null;
    roster.set(data.id, { slot: data.id, displayName: data.displayName, ...bio });
  }
  return roster;
}
