import {
  DEFAULT_TIMEZONE,
  MAX_REMINDER_OFFSETS,
  NOTIFICATION_CATEGORIES,
  type CategoryPreference,
  type NotificationCategory,
  type NotificationPreferences,
  type QuietHours,
  type ReminderOffset,
  isReminderOffset,
  isTimedCategory,
} from './types';

export const PREFERENCES_DOC_ID = 'settings';

export const DEFAULT_VOLUNTEER_OFFSETS: ReminderOffset[] = ['1d', '1h'];
export const DEFAULT_EVENT_OFFSETS: ReminderOffset[] = ['1d', '2h'];

export function defaultQuietHours(): QuietHours {
  return {
    enabled: false,
    startMinute: 21 * 60,
    endMinute: 7 * 60,
  };
}

export function defaultCategoryPreference(category: NotificationCategory): CategoryPreference {
  if (category === 'volunteerCommitments') {
    return { enabled: true, offsets: [...DEFAULT_VOLUNTEER_OFFSETS] };
  }
  if (category === 'savedCalendarEvents') {
    return { enabled: true, offsets: [...DEFAULT_EVENT_OFFSETS] };
  }
  // Optional: off until the member turns it on, including preference documents saved before it existed.
  if (category === 'volunteerHoursReporting') return { enabled: false };
  if (category === 'calendarDraftReviews' || category === 'volunteerDraftReviews') return { enabled: false };
  return { enabled: true };
}

export function defaultNotificationPreferences(): NotificationPreferences {
  const categories = Object.fromEntries(
    NOTIFICATION_CATEGORIES.map((category) => [category, defaultCategoryPreference(category)]),
  ) as Record<NotificationCategory, CategoryPreference>;

  return {
    masterEnabled: true,
    pushOptIn: false,
    timezone: DEFAULT_TIMEZONE,
    quietHours: defaultQuietHours(),
    categories,
    updatedAt: null,
  };
}

export function normalizeOffsets(value: unknown): ReminderOffset[] {
  if (!Array.isArray(value)) return [];
  const unique: ReminderOffset[] = [];
  for (const entry of value) {
    if (!isReminderOffset(entry)) continue;
    if (unique.includes(entry)) continue;
    unique.push(entry);
    if (unique.length >= MAX_REMINDER_OFFSETS) break;
  }
  return unique;
}

export function normalizeQuietHours(value: unknown): QuietHours {
  const defaults = defaultQuietHours();
  if (!value || typeof value !== 'object') return defaults;
  const raw = value as Record<string, unknown>;
  const startMinute =
    typeof raw.startMinute === 'number' && Number.isInteger(raw.startMinute) && raw.startMinute >= 0 && raw.startMinute <= 1439
      ? raw.startMinute
      : defaults.startMinute;
  const endMinute =
    typeof raw.endMinute === 'number' && Number.isInteger(raw.endMinute) && raw.endMinute >= 0 && raw.endMinute <= 1439
      ? raw.endMinute
      : defaults.endMinute;
  return {
    enabled: Boolean(raw.enabled),
    startMinute,
    endMinute,
  };
}

export function normalizeCategoryPreference(
  category: NotificationCategory,
  value: unknown,
): CategoryPreference {
  const defaults = defaultCategoryPreference(category);
  if (!value || typeof value !== 'object') return defaults;
  const raw = value as Record<string, unknown>;
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled;
  if (!isTimedCategory(category)) {
    return { enabled };
  }
  const offsets = normalizeOffsets(raw.offsets);
  return {
    enabled,
    offsets: offsets.length > 0 ? offsets : [...(defaults.offsets ?? [])],
  };
}

export function parseNotificationPreferences(data: Record<string, unknown> | null | undefined): NotificationPreferences {
  const defaults = defaultNotificationPreferences();
  if (!data) return defaults;

  const categories = { ...defaults.categories };
  const rawCategories =
    data.categories && typeof data.categories === 'object'
      ? (data.categories as Record<string, unknown>)
      : {};
  for (const category of NOTIFICATION_CATEGORIES) {
    categories[category] = normalizeCategoryPreference(category, rawCategories[category]);
  }

  return {
    masterEnabled: typeof data.masterEnabled === 'boolean' ? data.masterEnabled : defaults.masterEnabled,
    pushOptIn: typeof data.pushOptIn === 'boolean' ? data.pushOptIn : defaults.pushOptIn,
    timezone: DEFAULT_TIMEZONE,
    quietHours: normalizeQuietHours(data.quietHours),
    categories,
    updatedAt: data.updatedAt ?? null,
  };
}

export function preferencesWritePayload(prefs: NotificationPreferences): Record<string, unknown> {
  const categories: Record<string, CategoryPreference> = {};
  for (const category of NOTIFICATION_CATEGORIES) {
    const entry = prefs.categories[category];
    if (isTimedCategory(category)) {
      const offsets = normalizeOffsets(entry.offsets);
      categories[category] = {
        enabled: entry.enabled,
        offsets: offsets.length > 0 ? offsets : [...(defaultCategoryPreference(category).offsets ?? [])],
      };
    } else {
      categories[category] = { enabled: entry.enabled };
    }
  }

  return {
    masterEnabled: Boolean(prefs.masterEnabled),
    pushOptIn: Boolean(prefs.pushOptIn),
    timezone: DEFAULT_TIMEZONE,
    quietHours: normalizeQuietHours(prefs.quietHours),
    categories,
  };
}

export function categoryAllowsDelivery(
  prefs: NotificationPreferences,
  category: NotificationCategory,
): boolean {
  if (!prefs.masterEnabled) return false;
  return Boolean(prefs.categories[category]?.enabled);
}
