import type { APIRoute } from 'astro';
import { listingsForFeed } from '../../lib/calendar';
import { getCalendarOccurrences } from '../../lib/content';
import { buildIcs } from '../../lib/ics';

export const GET: APIRoute = async () => {
  const items = listingsForFeed(await getCalendarOccurrences());
  const body = buildIcs(items, {
    name: '1907.fyi',
    description:
      'Dates published in the 1907.fyi site files, updated when the site is rebuilt. Events posted through calendar administration are downloaded from each event page.',
  });
  return new Response(body, {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
  });
};
