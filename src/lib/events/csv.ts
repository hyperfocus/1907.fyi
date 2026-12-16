import { eventCategories } from '../schemas';
import { fieldErrorsFromZod, type FieldError } from '../ui/errors';
import {
  neutralizeSpreadsheetFormula,
  parseCsv,
  rowsToObjects,
  stringifyCsv,
} from '../csv';
import {
  EVENT_TIMEZONE,
  eventOrigins,
  eventSourceTypes,
  eventVerificationStatuses,
  firestoreRepeatIntervals,
  type CalendarEventDoc,
  type EventPublicationStatus,
  type EventVerificationStatus,
} from './types';
import { calendarEventInputSchema, type CalendarEventInput } from './validate';

/** Authoritative CSV column order for calendar bulk import/export. */
export const CALENDAR_CSV_COLUMNS = [
  'eventId',
  'title',
  'description',
  'category',
  'origin',
  'startDate',
  'endDate',
  'timeKnown',
  'startTime',
  'endTime',
  'location',
  'repeats',
  'repeatUntil',
  'weekday',
  'ordinalWeek',
  'exceptionDates',
  'sourceUrl',
  'sourceType',
  'verificationStatus',
  'verifiedDate',
] as const;

export type CalendarCsvColumn = (typeof CALENDAR_CSV_COLUMNS)[number];

export const CALENDAR_CSV_IMPORT_BATCH_SIZE = 5;
/** Pause between batches to stay within Spark read/write comfort. */
export const CALENDAR_CSV_BATCH_PAUSE_MS = 250;

export interface CalendarCsvRowInput {
  eventId?: string;
  title: string;
  description: string;
  category: string;
  origin: string;
  startDate: string;
  endDate?: string | null;
  timeKnown: boolean;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  repeats: string;
  repeatUntil?: string | null;
  weekday?: number | null;
  ordinalWeek?: number | null;
  exceptionDates: string[];
  sourceUrl?: string | null;
  sourceType?: string | null;
  verificationStatus: string;
  verifiedDate?: string | null;
}

export type CalendarCsvOperation = 'create' | 'update' | 'skip';

export interface CalendarCsvPreviewRow {
  rowNumber: number;
  included: boolean;
  operation: CalendarCsvOperation;
  eventId?: string;
  title: string;
  startDate: string;
  raw: Record<string, string>;
  parsed?: CalendarCsvRowInput;
  /** Payload ready for create/update (status/verification adjusted). */
  payload?: CalendarEventInput;
  fieldErrors: FieldError[];
  warnings: string[];
  existing?: CalendarEventDoc;
  touchesPublic: boolean;
}

export interface CalendarCsvPreview {
  rows: CalendarCsvPreviewRow[];
  headerErrors: string[];
}

export interface CalendarCsvImportResult {
  succeeded: number;
  skipped: number;
  failed: number;
  results: Array<{
    rowNumber: number;
    ok: boolean;
    skipped?: boolean;
    eventId?: string;
    operation?: CalendarCsvOperation;
    error?: string;
  }>;
}

function blankToNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed ? trimmed : null;
}

function parseBoolean(value: string | undefined, field: string, errors: FieldError[]): boolean {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === '') return false;
  errors.push({ field, message: 'Use true or false.' });
  return false;
}

function parseOptionalInt(value: string | undefined, field: string, errors: FieldError[]): number | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  const num = Number(raw);
  if (!Number.isInteger(num)) {
    errors.push({ field, message: 'Must be a whole number.' });
    return null;
  }
  return num;
}

function parseExceptionDates(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[\s,|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Convert a CSV record into typed row fields without schema validation. */
export function coerceCalendarCsvRecord(record: Record<string, string>): {
  row: CalendarCsvRowInput;
  fieldErrors: FieldError[];
} {
  const fieldErrors: FieldError[] = [];
  const eventId = blankToNull(record.eventId) ?? undefined;
  const timeKnown = parseBoolean(record.timeKnown, 'timeKnown', fieldErrors);
  const row: CalendarCsvRowInput = {
    eventId,
    title: (record.title ?? '').trim(),
    description: (record.description ?? '').trim(),
    category: (record.category ?? '').trim(),
    origin: (record.origin ?? '').trim(),
    startDate: (record.startDate ?? '').trim(),
    endDate: blankToNull(record.endDate),
    timeKnown,
    startTime: timeKnown ? blankToNull(record.startTime) : null,
    endTime: timeKnown ? blankToNull(record.endTime) : null,
    location: blankToNull(record.location),
    repeats: (record.repeats ?? '').trim() || 'none',
    repeatUntil: blankToNull(record.repeatUntil),
    weekday: parseOptionalInt(record.weekday, 'weekday', fieldErrors),
    ordinalWeek: parseOptionalInt(record.ordinalWeek, 'ordinalWeek', fieldErrors),
    exceptionDates: parseExceptionDates(record.exceptionDates),
    sourceUrl: blankToNull(record.sourceUrl),
    sourceType: blankToNull(record.sourceType),
    verificationStatus: (record.verificationStatus ?? '').trim() || 'unverified',
    verifiedDate: blankToNull(record.verifiedDate),
  };
  return { row, fieldErrors };
}

function duplicateKey(title: string, startDate: string, startTime: string | null | undefined): string {
  return `${title.trim().toLowerCase()}|${startDate}|${startTime ?? ''}`;
}

function cell(value: string | number | boolean | null | undefined): string {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

function exportCell(value: string | number | boolean | null | undefined): string {
  return neutralizeSpreadsheetFormula(cell(value));
}

/** Example rows for the downloadable template — not production seed data. */
export function calendarCsvTemplateRows(): string[][] {
  const header = [...CALENDAR_CSV_COLUMNS];
  const exampleCreate = [
    '', // eventId empty = create
    'Example lodge social (template only)',
    'Template example. Replace with a real notice before importing. Do not publish unverified election dates.',
    'social',
    'independent',
    '2027-06-15',
    '',
    'true',
    '18:00',
    '20:00',
    'Lodge hall',
    'none',
    '',
    '',
    '',
    '',
    'https://example.com/notice',
    'independent-editor',
    'unverified',
    '',
  ];
  const exampleUpdate = [
    'EXISTING_EVENT_ID',
    'Example update row (template only)',
    'Leave eventId blank to create. Set eventId from an export to update that draft. New imports stay drafts and unverified.',
    'committee',
    'lodge-official',
    '2027-07-01',
    '2027-07-01',
    'false',
    '',
    '',
    'Committee room',
    'monthly-weekday',
    '2027-12-31',
    '2',
    '1',
    '2027-09-07',
    'https://example.com/official-notice',
    'lodge-notice',
    'unverified',
    '',
  ];
  return [header, exampleCreate, exampleUpdate];
}

export function buildCalendarCsvTemplate(): string {
  return stringifyCsv(calendarCsvTemplateRows());
}

export function eventsToCsv(events: CalendarEventDoc[]): string {
  const rows: string[][] = [[...CALENDAR_CSV_COLUMNS]];
  for (const event of events) {
    rows.push([
      exportCell(event.id),
      exportCell(event.title),
      exportCell(event.description),
      exportCell(event.category),
      exportCell(event.origin),
      exportCell(event.startDate),
      exportCell(event.endDate),
      exportCell(event.timeKnown),
      exportCell(event.startTime),
      exportCell(event.endTime),
      exportCell(event.location),
      exportCell(event.repeats),
      exportCell(event.repeatUntil),
      exportCell(event.weekday),
      exportCell(event.ordinalWeek),
      exportCell((event.exceptionDates ?? []).join(', ')),
      exportCell(event.sourceUrl),
      exportCell(event.sourceType),
      exportCell(event.verificationStatus),
      exportCell(event.verifiedDate),
    ]);
  }
  return stringifyCsv(rows);
}

function isPublicStatus(status: EventPublicationStatus): boolean {
  return status === 'published' || status === 'cancelled';
}

/**
 * Build a validated import payload.
 * Creates always draft + unverified. Updates preserve publication status and never
 * silently upgrade verification to verified from CSV.
 */
export function buildImportPayload(
  row: CalendarCsvRowInput,
  existing: CalendarEventDoc | undefined,
): { payload?: CalendarEventInput; fieldErrors: FieldError[]; warnings: string[] } {
  const warnings: string[] = [];
  const status: EventPublicationStatus = existing?.status ?? 'draft';
  let verificationStatus: EventVerificationStatus = 'unverified';
  let verifiedDate: string | null = null;

  if (existing) {
    verificationStatus = existing.verificationStatus;
    verifiedDate = existing.verifiedDate ?? null;
    if (row.verificationStatus === 'verified' && existing.verificationStatus !== 'verified') {
      warnings.push(
        'CSV asked for verified; import will not mark information verified. Use the editor after checking the source.',
      );
    } else if (row.verificationStatus === 'needs-review') {
      verificationStatus = 'needs-review';
      verifiedDate = null;
      warnings.push('Verification set to needs-review from CSV.');
    } else if (row.verificationStatus === 'unverified') {
      verificationStatus = 'unverified';
      verifiedDate = null;
    }
  } else if (row.verificationStatus === 'verified') {
    warnings.push('New imports stay unverified even when CSV says verified.');
  } else if (row.verificationStatus === 'needs-review') {
    verificationStatus = 'needs-review';
  }

  const candidate = {
    title: row.title,
    description: row.description,
    category: row.category,
    origin: row.origin,
    startDate: row.startDate,
    endDate: row.endDate ?? null,
    timeKnown: row.timeKnown,
    startTime: row.startTime ?? null,
    endTime: row.endTime ?? null,
    location: row.location ?? null,
    timezone: EVENT_TIMEZONE,
    repeats: row.repeats,
    repeatUntil: row.repeatUntil ?? null,
    weekday: row.weekday ?? null,
    ordinalWeek: row.ordinalWeek ?? null,
    exceptionDates: row.exceptionDates,
    status,
    cancellationNotice: existing?.cancellationNotice ?? null,
    demonstration: false as const,
    sourceUrl: row.sourceUrl ?? null,
    sourceType: row.sourceType ?? null,
    verificationStatus,
    verifiedDate,
  };

  const parsed = calendarEventInputSchema.safeParse(candidate);
  if (!parsed.success) {
    return { fieldErrors: fieldErrorsFromZod(parsed.error), warnings };
  }
  return { payload: parsed.data, fieldErrors: [], warnings };
}

export function previewCalendarCsv(
  csvText: string,
  existingEvents: CalendarEventDoc[],
): CalendarCsvPreview {
  const headerErrors: string[] = [];
  let rows: string[][];
  try {
    rows = parseCsv(csvText);
  } catch (error) {
    return {
      headerErrors: [error instanceof Error ? error.message : 'Could not parse CSV.'],
      rows: [],
    };
  }

  if (rows.length === 0) {
    return { headerErrors: ['CSV is empty.'], rows: [] };
  }

  const { headers, records } = rowsToObjects(rows);
  const normalizedHeaders = headers.map((header) => header.trim());
  const missing = CALENDAR_CSV_COLUMNS.filter((column) => !normalizedHeaders.includes(column));
  if (missing.length) {
    headerErrors.push(`Missing required columns: ${missing.join(', ')}.`);
  }
  const unknown = normalizedHeaders.filter(
    (header) => header && !(CALENDAR_CSV_COLUMNS as readonly string[]).includes(header),
  );
  if (unknown.length) {
    headerErrors.push(`Unknown columns will be ignored: ${unknown.join(', ')}.`);
  }

  const byId = new Map(existingEvents.map((event) => [event.id, event]));
  const existingKeys = new Map<string, string[]>();
  for (const event of existingEvents) {
    const key = duplicateKey(event.title, event.startDate, event.startTime);
    const list = existingKeys.get(key) ?? [];
    list.push(event.id);
    existingKeys.set(key, list);
  }

  const csvKeyCounts = new Map<string, number[]>();
  const previewRows: CalendarCsvPreviewRow[] = [];

  records.forEach((record, index) => {
    const rowNumber = index + 2; // 1-based file line for data (header is 1)
    const empty = Object.values(record).every((value) => !String(value).trim());
    if (empty) return;

    const { row, fieldErrors: coerceErrors } = coerceCalendarCsvRecord(record);
    const warnings: string[] = [];
    let existing: CalendarEventDoc | undefined;
    let operation: CalendarCsvOperation = 'create';

    if (row.eventId) {
      existing = byId.get(row.eventId);
      if (!existing) {
        coerceErrors.push({
          field: 'eventId',
          message: 'No existing event matches this eventId. Import will not create with a client-chosen id.',
        });
        operation = 'skip';
      } else {
        operation = 'update';
      }
    }

    const key = duplicateKey(row.title, row.startDate, row.startTime);
    const keyRows = csvKeyCounts.get(key) ?? [];
    keyRows.push(rowNumber);
    csvKeyCounts.set(key, keyRows);

    if (!row.eventId) {
      const matches = existingKeys.get(key) ?? [];
      if (matches.length) {
        warnings.push(
          `Possible duplicate of existing event ${matches.join(', ')} (same title, date, and time). Exclude this row or set eventId to update.`,
        );
      }
    }

    const built =
      coerceErrors.length || operation === 'skip'
        ? { fieldErrors: [] as FieldError[], warnings: [] as string[], payload: undefined }
        : buildImportPayload(row, existing);

    const allErrors = [...coerceErrors, ...built.fieldErrors];
    const allWarnings = [...warnings, ...built.warnings];
    const touchesPublic = Boolean(existing && isPublicStatus(existing.status));

    previewRows.push({
      rowNumber,
      included: allErrors.length === 0 && Boolean(built.payload),
      operation: allErrors.length || !built.payload ? 'skip' : operation,
      eventId: row.eventId,
      title: row.title || `(row ${rowNumber})`,
      startDate: row.startDate,
      raw: record,
      parsed: row,
      payload: built.payload,
      fieldErrors: allErrors,
      warnings: allWarnings,
      existing,
      touchesPublic,
    });
  });

  for (const [, lineNumbers] of csvKeyCounts) {
    if (lineNumbers.length < 2) continue;
    for (const line of lineNumbers) {
      const preview = previewRows.find((row) => row.rowNumber === line);
      if (!preview) continue;
      preview.warnings.push(
        `Duplicate within CSV (same title, date, and time) on rows ${lineNumbers.join(', ')}.`,
      );
    }
  }

  return { headerErrors, rows: previewRows };
}

export function calendarCsvEnumerations() {
  return {
    timezone: EVENT_TIMEZONE,
    category: [...eventCategories],
    origin: [...eventOrigins],
    repeats: [...firestoreRepeatIntervals],
    sourceType: [...eventSourceTypes],
    verificationStatus: [...eventVerificationStatuses],
    timeKnown: ['true', 'false'],
    weekday: '0 (Sunday) through 6 (Saturday)',
    ordinalWeek: '1, 2, 3, 4, or -1 (last)',
  };
}

export function downloadTextFile(filename: string, contents: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function runBoundedImport(
  rows: CalendarCsvPreviewRow[],
  options: {
    uid: string;
    confirmPublicUpdates: boolean;
    createEvent: (payload: CalendarEventInput, uid: string) => Promise<CalendarEventDoc>;
    updateEvent: (id: string, payload: CalendarEventInput, uid: string) => Promise<CalendarEventDoc>;
    onProgress?: (done: number, total: number, rowNumber: number) => void;
    pauseMs?: number;
    batchSize?: number;
  },
): Promise<CalendarCsvImportResult> {
  const included = rows.filter((row) => row.included);
  const results: CalendarCsvImportResult['results'] = [];
  let succeeded = 0;
  let failed = 0;
  const skipped = rows.length - included.length;
  const batchSize = options.batchSize ?? CALENDAR_CSV_IMPORT_BATCH_SIZE;
  const pauseMs = options.pauseMs ?? CALENDAR_CSV_BATCH_PAUSE_MS;

  for (const row of rows) {
    if (!row.included) {
      results.push({ rowNumber: row.rowNumber, ok: false, skipped: true });
    }
  }

  for (let index = 0; index < included.length; index += 1) {
    const row = included[index]!;
    if (row.touchesPublic && !options.confirmPublicUpdates) {
      failed += 1;
      results.push({
        rowNumber: row.rowNumber,
        ok: false,
        error: 'Public event update blocked until confirmed.',
        operation: row.operation,
      });
      options.onProgress?.(index + 1, included.length, row.rowNumber);
      continue;
    }
    if (!row.payload || row.operation === 'skip') {
      failed += 1;
      results.push({
        rowNumber: row.rowNumber,
        ok: false,
        error: row.fieldErrors[0]?.message ?? 'Row is not importable.',
        operation: row.operation,
      });
      options.onProgress?.(index + 1, included.length, row.rowNumber);
      continue;
    }

    try {
      if (row.operation === 'update' && row.eventId) {
        const saved = await options.updateEvent(row.eventId, row.payload, options.uid);
        succeeded += 1;
        results.push({
          rowNumber: row.rowNumber,
          ok: true,
          eventId: saved.id,
          operation: 'update',
        });
      } else {
        const saved = await options.createEvent(row.payload, options.uid);
        succeeded += 1;
        results.push({
          rowNumber: row.rowNumber,
          ok: true,
          eventId: saved.id,
          operation: 'create',
        });
      }
    } catch (error) {
      failed += 1;
      results.push({
        rowNumber: row.rowNumber,
        ok: false,
        error: error instanceof Error ? error.message : 'Import failed for this row.',
        operation: row.operation,
        eventId: row.eventId,
      });
    }

    options.onProgress?.(index + 1, included.length, row.rowNumber);
    if ((index + 1) % batchSize === 0 && index + 1 < included.length && pauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }

  results.sort((a, b) => a.rowNumber - b.rowNumber);
  return { succeeded, skipped, failed, results };
}
