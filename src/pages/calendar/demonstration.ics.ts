import type { APIRoute } from 'astro';
import { listingsForFeed } from '../../lib/calendar';
import { getCalendarOccurrences } from '../../lib/content';
import { buildIcs } from '../../lib/ics';

export const GET: APIRoute = async () => {
  const items = listingsForFeed(await getCalendarOccurrences(), 'demonstration');
  const body = buildIcs(items, {
    name: '1907.fyi demonstration calendar',
    description: 'Sample dates for trying the 1907.fyi calendar. These are not lodge events and not volunteer commitments.',
  });
  return new Response(body, {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
  });
};
