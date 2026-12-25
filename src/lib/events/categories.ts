/** Calendar event categories, shared by the content schemas, Firestore validation and the MCP service. */
export const eventCategories = ['official', 'social', 'volunteer', 'committee', 'other'] as const;
export type EventCategory = (typeof eventCategories)[number];
