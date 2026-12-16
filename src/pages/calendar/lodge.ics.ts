import type { APIRoute } from 'astro';
import { listingsForFeed } from '../../lib/calendar';
import { getCalendarOccurrences } from '../../lib/content';
import { buildIcs } from '../../lib/ics';

export const GET: APIRoute = async () => {
  const items = listingsForFeed(await getCalendarOccurrences(), 'lodge');
  const body = buildIcs(items, {
    name: '1907.fyi',
    description: 'Verified lodge dates from 1907.fyi. Demonstration dates are not included.',
  });
  return new Response(body, {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
  });
};
