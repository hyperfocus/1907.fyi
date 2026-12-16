import { describe, expect, it } from 'vitest';
import { neutralizeSpreadsheetFormula, parseCsv, stringifyCsv, stripBom } from '../src/lib/csv';
import {
  buildCalendarCsvTemplate,
  buildImportPayload,
  coerceCalendarCsvRecord,
  eventsToCsv,
  previewCalendarCsv,
  runBoundedImport,
  CALENDAR_CSV_COLUMNS,
} from '../src/lib/events/csv';
import { EVENT_TIMEZONE, type CalendarEventDoc } from '../src/lib/events/types';
import type { CalendarEventInput } from '../src/lib/events/validate';

function sampleEvent(overrides: Partial<CalendarEventDoc> = {}): CalendarEventDoc {
  return {
    id: 'evt_1',
    title: 'Lodge coffee',
    description: 'A social hour for members in the hall.',
    category: 'social',
    origin: 'independent',
    startDate: '2027-05-01',
    endDate: null,
    timeKnown: true,
    startTime: '10:00',
    endTime: '11:00',
    location: 'Hall',
    timezone: EVENT_TIMEZONE,
    repeats: 'none',
    repeatUntil: null,
    weekday: null,
    ordinalWeek: null,
    exceptionDates: [],
    status: 'draft',
    cancellationNotice: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: 'independent-editor',
    verificationStatus: 'unverified',
    verifiedDate: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe('csv parser', () => {
  it('parses quoted multiline fields and strips a UTF-8 BOM', () => {
    const text = stripBom(
      '\uFEFF' +
        stringifyCsv([
          ['title', 'description'],
          ['Hello', 'Line 1\nLine 2, still going'],
        ]),
    );
    const rows = parseCsv(text);
    expect(rows[0]).toEqual(['title', 'description']);
    expect(rows[1]?.[1]).toBe('Line 1\nLine 2, still going');
  });

  it('neutralizes spreadsheet formula injection', () => {
    expect(neutralizeSpreadsheetFormula('=cmd')).toBe("'=cmd");
    expect(neutralizeSpreadsheetFormula('+1')).toBe("'+1");
    expect(neutralizeSpreadsheetFormula('safe')).toBe('safe');
  });
});

describe('calendar csv contract', () => {
  it('ships a template with the authoritative header and example rows', () => {
    const rows = parseCsv(buildCalendarCsvTemplate());
    expect(rows[0]).toEqual([...CALENDAR_CSV_COLUMNS]);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows[1]?.[1]).toMatch(/template/i);
  });

  it('exports eventId and formula-safe cells', () => {
    const csv = eventsToCsv([
      sampleEvent({ title: '=HACK', description: 'Normal description text here.' }),
    ]);
    expect(csv).toContain('evt_1');
    expect(csv).toContain("'=HACK");
  });

  it('validates rows, flags duplicates, and defaults creates to draft/unverified', () => {
    const header = CALENDAR_CSV_COLUMNS.join(',');
    const good =
      ',Coffee social,A friendly lodge social gathering.,social,independent,2027-05-01,,true,10:00,11:00,Hall,none,,,,,,independent-editor,unverified,';
    const dup =
      ',Coffee social,A friendly lodge social gathering.,social,independent,2027-05-01,,true,10:00,11:00,Hall,none,,,,,,independent-editor,verified,';
    const preview = previewCalendarCsv(`${header}\n${good}\n${dup}\n`, [sampleEvent()]);
    expect(preview.headerErrors).toEqual([]);
    expect(preview.rows).toHaveLength(2);
    expect(preview.rows[0]?.warnings.some((item) => /duplicate/i.test(item))).toBe(true);
    expect(preview.rows[1]?.warnings.some((item) => /verified/i.test(item))).toBe(true);
    expect(preview.rows[0]?.payload?.status).toBe('draft');
    expect(preview.rows[0]?.payload?.verificationStatus).toBe('unverified');
  });

  it('preserves publication status on update payloads and never auto-verifies', () => {
    const existing = sampleEvent({
      status: 'published',
      verificationStatus: 'unverified',
      category: 'social',
      origin: 'independent',
      sourceUrl: 'https://example.com/notice',
      sourceType: 'independent-editor',
    });
    const { row } = coerceCalendarCsvRecord({
      eventId: existing.id,
      title: existing.title,
      description: existing.description,
      category: existing.category,
      origin: existing.origin,
      startDate: existing.startDate,
      endDate: '',
      timeKnown: 'true',
      startTime: '10:00',
      endTime: '11:00',
      location: 'Hall',
      repeats: 'none',
      repeatUntil: '',
      weekday: '',
      ordinalWeek: '',
      exceptionDates: '',
      sourceUrl: 'https://example.com/notice',
      sourceType: 'independent-editor',
      verificationStatus: 'verified',
      verifiedDate: '2027-04-01',
    });
    const built = buildImportPayload(row, existing);
    expect(built.fieldErrors).toEqual([]);
    expect(built.payload?.status).toBe('published');
    expect(built.payload?.verificationStatus).toBe('unverified');
    expect(built.warnings.some((item) => /verified/i.test(item))).toBe(true);
  });

  it('supports export/reimport round trip for updates', () => {
    const existing = sampleEvent({ id: 'round_1', title: 'Round trip social event' });
    const exported = eventsToCsv([existing]);
    const preview = previewCalendarCsv(exported, [existing]);
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0]?.operation).toBe('update');
    expect(preview.rows[0]?.eventId).toBe('round_1');
    expect(preview.rows[0]?.included).toBe(true);
  });

  it('records partial failures without treating successes as failures', async () => {
    const header = CALENDAR_CSV_COLUMNS.join(',');
    const rowA =
      ',Alpha social night,Description long enough for schema.,social,independent,2027-08-01,,false,,,,none,,,,,,independent-editor,unverified,';
    const rowB =
      ',Beta social night,Description long enough for schema.,social,independent,2027-08-02,,false,,,,none,,,,,,independent-editor,unverified,';
    const preview = previewCalendarCsv(`${header}\n${rowA}\n${rowB}\n`, []);
    let calls = 0;
    const result = await runBoundedImport(preview.rows, {
      uid: 'user_1',
      confirmPublicUpdates: false,
      pauseMs: 0,
      batchSize: 1,
      async createEvent(payload: CalendarEventInput) {
        calls += 1;
        if (calls === 2) throw new Error('Simulated failure');
        return sampleEvent({ id: `created_${calls}`, title: payload.title, status: payload.status });
      },
      async updateEvent() {
        throw new Error('unexpected update');
      },
    });
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.results.filter((item) => item.ok)).toHaveLength(1);
  });
});
