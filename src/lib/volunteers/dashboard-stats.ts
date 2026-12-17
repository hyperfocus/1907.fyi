import { isOpportunityOver } from './schedule';
import type { VolunteerOpportunityDoc } from './types';

export interface DashboardStats {
  open: number;
  filled: number;
  upcoming: number;
  requested: number;
  confirmed: number;
  remaining: number;
}

/** Aggregate organizer dashboard figures from the opportunities already loaded in the UI. */
export function computeDashboardStats(items: VolunteerOpportunityDoc[]): DashboardStats {
  const stats: DashboardStats = { open: 0, filled: 0, upcoming: 0, requested: 0, confirmed: 0, remaining: 0 };
  for (const item of items) {
    if (item.status === 'open') stats.open += 1;
    if (item.status === 'filled') stats.filled += 1;
    const live = (item.status === 'open' || item.status === 'filled') && !isOpportunityOver(item);
    if (live) {
      stats.upcoming += 1;
      stats.requested += item.volunteersRequested;
      stats.confirmed += item.confirmedCount;
      stats.remaining += Math.max(0, item.volunteersRequested - item.confirmedCount);
    }
  }
  return stats;
}
