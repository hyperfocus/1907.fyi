import { describe, expect, it } from 'vitest';
import { neutralizeSpreadsheetFormula, parseCsv, rowsToObjects, stringifyCsv, stripBom } from '../src/lib/csv';
import {
  buildCalendarCsvTemplate,
  buildImportPayload,
  coerceCalendarCsvRecord,
  eventsToCsv,
  hasMaterialVerificationChange,
  previewCalendarCsv,
  runBoundedImport,
  CALENDAR_CSV_COLUMNS,
  CALENDAR_CSV_OPTIONAL_COLUMNS,
} from '../src/lib/events/csv';
import { EVENT_TIMEZONE, type CalendarEventDoc } from '../src/lib/events/types';
import type { CalendarEventInput } from '../src/lib/events/validate';

/** The header files exported before sourceMedium and sourceAttribution existed. */
const LEGACY_HEADER = CALENDAR_CSV_COLUMNS.filter((column) => !CALENDAR_CSV_OPTIONAL_COLUMNS.includes(column)).join(',');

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

  it('neutralizes spreadsheet formula injection while keeping bare integers', () => {
    expect(neutralizeSpreadsheetFormula('=cmd')).toBe("'=cmd");
    expect(neutralizeSpreadsheetFormula('+1abc')).toBe("'+1abc");
    expect(neutralizeSpreadsheetFormula('-1')).toBe('-1');
    expect(neutralizeSpreadsheetFormula('safe')).toBe('safe');
  });

  it('rejects malformed column counts instead of padding', () => {
    const { records, malformedRowNumbers } = rowsToObjects([
      ['a', 'b', 'c'],
      ['1', '2'],
      ['1', '2', '3'],
      ['1', '2', '3', '4'],
    ]);
    expect(malformedRowNumbers).toEqual([2, 4]);
    expect(records).toEqual([{ a: '1', b: '2', c: '3' }]);
  });
});

describe('calendar csv contract', () => {
  it('ships a template with the authoritative header and example rows', () => {
    const rows = parseCsv(buildCalendarCsvTemplate());
    expect(rows[0]).toEqual([...CALENDAR_CSV_COLUMNS]);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows[1]?.[1]).toMatch(/template/i);
  });

  it('exports eventId and formula-safe text cells', () => {
    const csv = eventsToCsv([
      sampleEvent({ title: '=HACK', description: 'Normal description text here.' }),
    ]);
    expect(csv).toContain('evt_1');
    expect(csv).toContain("'=HACK");
  });

  it('round-trips monthly-weekday ordinalWeek=-1 without formula corruption', () => {
    const existing = sampleEvent({
      id: 'ord_1',
      title: 'Last Tuesday committee',
      description: 'Monthly last-Tuesday committee meeting for members.',
      category: 'committee',
      origin: 'lodge-official',
      repeats: 'monthly-weekday',
      repeatUntil: '2027-12-31',
      weekday: 2,
      ordinalWeek: -1,
      sourceUrl: 'https://example.com/notice',
      sourceType: 'lodge-notice',
      verificationStatus: 'verified',
      verifiedDate: '2026-10-01',
      status: 'draft',
    });
    const exported = eventsToCsv([existing]);
    expect(exported).toMatch(/,-1,/);
    expect(exported).not.toMatch(/,'-1,/);
    const preview = previewCalendarCsv(exported, [existing]);
    expect(preview.headerErrors).toEqual([]);
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0]?.included).toBe(true);
    expect(preview.rows[0]?.payload?.ordinalWeek).toBe(-1);
    expect(preview.rows[0]?.payload?.verificationStatus).toBe('verified');
  });

  it('blocks missing or duplicate headers and warns on unknown columns', () => {
    const missing = previewCalendarCsv('title,description\nHello,World\n', []);
    expect(missing.headerErrors.some((item) => /Missing required columns/i.test(item))).toBe(true);
    expect(missing.rows).toHaveLength(0);

    const duplicateHeader = [...CALENDAR_CSV_COLUMNS, 'title'].join(',');
    const dup = previewCalendarCsv(`${duplicateHeader}\n`, []);
    expect(dup.headerErrors.some((item) => /Duplicate headers/i.test(item))).toBe(true);

    const withUnknown = [...CALENDAR_CSV_COLUMNS, 'extraNote'].join(',');
    const unknown = previewCalendarCsv(`${withUnknown}\n`, []);
    expect(unknown.headerErrors).toEqual([]);
    expect(unknown.headerWarnings.some((item) => /Unknown columns/i.test(item))).toBe(true);
  });

  it('rejects malformed row column counts in preview', () => {
    const header = LEGACY_HEADER;
    const short =
      ',Short row only';
    const preview = previewCalendarCsv(`${header}\n${short}\n`, []);
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0]?.included).toBe(false);
    expect(preview.rows[0]?.fieldErrors[0]?.message).toMatch(/columns/i);
  });

  it('validates rows, flags duplicates, and defaults creates to draft/unverified', () => {
    const header = LEGACY_HEADER;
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

  it('preserves verified status on unchanged round-trips and invalidates material changes', () => {
    const existing = sampleEvent({
      status: 'draft',
      verificationStatus: 'verified',
      verifiedDate: '2026-11-01',
      category: 'social',
      origin: 'independent',
      sourceUrl: 'https://example.com/notice',
      sourceType: 'independent-editor',
    });

    const unchanged = coerceCalendarCsvRecord({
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
      verifiedDate: '2026-11-01',
    }).row;
    expect(hasMaterialVerificationChange(unchanged, existing)).toBe(false);
    const preserved = buildImportPayload(unchanged, existing);
    expect(preserved.payload?.groupId).toBeNull();
    expect(buildImportPayload(unchanged, { ...existing, groupId: 'activities' }).payload?.groupId).toBe('activities');
    expect(preserved.payload?.verificationStatus).toBe('verified');
    expect(preserved.payload?.verifiedDate).toBe('2026-11-01');
    expect(preserved.warnings.some((item) => /preserved/i.test(item))).toBe(true);

    const changed = { ...unchanged, title: 'Lodge coffee updated title' };
    expect(hasMaterialVerificationChange(changed, existing)).toBe(true);
    const invalidated = buildImportPayload(changed, existing);
    expect(invalidated.payload?.verificationStatus).toBe('needs-review');
    expect(invalidated.payload?.verifiedDate).toBeNull();
    expect(invalidated.warnings.some((item) => /needs-review|re-verify/i.test(item))).toBe(true);
  });

  it('blocks material CSV changes to verified public official events', () => {
    const existing = sampleEvent({
      status: 'published',
      verificationStatus: 'verified',
      verifiedDate: '2026-11-01',
      category: 'official',
      origin: 'lodge-official',
      sourceUrl: 'https://example.com/official',
      sourceType: 'lodge-notice',
      title: 'Official lodge meeting notice',
      description: 'Verified official meeting listing for members.',
    });
    const { row } = coerceCalendarCsvRecord({
      eventId: existing.id,
      title: 'Official lodge meeting notice CHANGED',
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
      sourceUrl: 'https://example.com/official',
      sourceType: 'lodge-notice',
      verificationStatus: 'verified',
      verifiedDate: '2026-11-01',
    });
    const built = buildImportPayload(row, existing);
    expect(built.payload).toBeUndefined();
    expect(built.fieldErrors.some((item) => item.field === 'verificationStatus')).toBe(true);
  });

  it('preserves publication status on update payloads and never auto-verifies upgrades', () => {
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
      verifiedDate: '2026-11-01',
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

  it('round-trips an offline source and keeps it when an older file omits the source columns', () => {
    const existing = sampleEvent({
      id: 'offline_1',
      category: 'official',
      origin: 'lodge-official',
      status: 'published',
      sourceUrl: null,
      sourceType: 'lodge-notice',
      sourceMedium: 'offline',
      sourceAttribution: 'Notice posted in the lodge, December 20, 2026',
      verificationStatus: 'verified',
      verifiedDate: '2026-12-20',
    });
    const exported = eventsToCsv([existing]);
    expect(parseCsv(exported)[1]?.slice(-2)).toEqual(['offline', 'Notice posted in the lodge, December 20, 2026']);
    const roundTrip = previewCalendarCsv(exported, [existing]).rows[0];
    expect(roundTrip?.fieldErrors).toEqual([]);
    expect(roundTrip?.payload).toMatchObject({ sourceMedium: 'offline', sourceAttribution: existing.sourceAttribution, verificationStatus: 'verified' });

    const legacy = parseCsv(exported).map((row) => row.slice(0, -2));
    const fromOlderFile = previewCalendarCsv(stringifyCsv(legacy), [existing]);
    expect(fromOlderFile.headerErrors).toEqual([]);
    expect(fromOlderFile.rows[0]?.payload).toMatchObject({
      sourceMedium: 'offline',
      sourceAttribution: existing.sourceAttribution,
      verificationStatus: 'verified',
    });

    // Clearing the description in the file is a material change, so verification does not carry over.
    const cleared = parseCsv(exported);
    cleared[1]![cleared[1]!.length - 1] = '';
    expect(previewCalendarCsv(stringifyCsv(cleared), [existing]).rows[0]?.fieldErrors[0]?.message).toMatch(/re-verification/);
  });

  it('records partial failures without treating successes as failures', async () => {
    const header = LEGACY_HEADER;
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
    expect(result.results.find((item) => !item.ok && !item.skipped)?.error).toMatch(/Simulated failure/);
  });
});
