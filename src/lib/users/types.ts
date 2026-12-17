import type { AssignableWebsiteRole, SiteRole } from '../access';

export type { AssignableWebsiteRole, SiteRole };

export interface ManagedUserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string | null;
  role: SiteRole;
  createdAt: unknown;
  updatedAt: unknown;
  lastRoleAuditId?: string | null;
}

export interface UserRoleAuditRecord {
  targetUid: string;
  byUid: string;
  beforeRole: AssignableWebsiteRole;
  afterRole: AssignableWebsiteRole;
  reason: string;
  at: unknown;
}

export type UserListSort = 'displayName-asc' | 'displayName-desc' | 'createdAt-asc' | 'createdAt-desc';

export const USER_PAGE_SIZE = 40;
