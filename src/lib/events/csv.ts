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
  eventSourceMedia,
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
  'sourceMedium',
  'sourceAttribution',
] as const;

export type CalendarCsvColumn = (typeof CALENDAR_CSV_COLUMNS)[number];

/** Added after the first export format. A file without them still imports, and an update keeps the event's values. */
export const CALENDAR_CSV_OPTIONAL_COLUMNS: readonly CalendarCsvColumn[] = ['sourceMedium', 'sourceAttribution'];

export const CALENDAR_CSV_IMPORT_BATCH_SIZE = 5;
/** Pause between batches to stay within Spark read/write comfort. */
export const CALENDAR_CSV_BATCH_PAUSE_MS = 250;

/** Fields that affect what was verified — changes require re-verification. */
export const VERIFICATION_MATERIAL_FIELDS = [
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
  'sourceMedium',
  'sourceAttribution',
] as const;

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
  /** undefined when the column is absent from the file. */
  sourceMedium?: string | null;
  sourceAttribution?: string | null;
  verificationStatus: string;
  verifiedDate?: string | null;
}

export type CalendarCsvOperation = 'create' | 'update' | 'skip';

export interface CalendarCsvPreviewRow {
  rowNumber: number;
  included: boolean;
  /** Successfully committed during this preview session — cannot be reselected. */
  imported: boolean;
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
  /** Last import attempt failure for this row (retryable when included). */
  importError?: string;
  existing?: CalendarEventDoc;
  touchesPublic: boolean;
}

export interface CalendarCsvPreview {
  rows: CalendarCsvPreviewRow[];
  /** Blocking structural problems (missing/duplicate headers, empty file, parse failure). */
  headerErrors: string[];
  /** Nonblocking notes (unknown columns ignored). */
  headerWarnings: string[];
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

/** Strip a leading apostrophe Excel may keep after formula-safe export of numbers. */
function stripLeadingApostrophe(value: string): string {
  return value.startsWith("'") ? value.slice(1) : value;
}

function parseBoolean(value: string | undefined, field: string, errors: FieldError[]): boolean {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === '') return false;
  errors.push({ field, message: 'Use true or false.' });
  return false;
}

function parseOptionalInt(value: string | undefined, field: string, errors: FieldError[]): number | null {
  const raw = stripLeadingApostrophe((value ?? '').trim());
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
    .filter(Boolean)
    .sort();
}

function normalizeNullable(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
}

function normalizeExceptions(values: string[] | null | undefined): string {
  return [...(values ?? [])].map((item) => item.trim()).filter(Boolean).sort().join(',');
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
    sourceMedium: 'sourceMedium' in record ? blankToNull(record.sourceMedium) : undefined,
    sourceAttribution: 'sourceAttribution' in record ? blankToNull(record.sourceAttribution) : undefined,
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

function exportTextCell(value: string | number | boolean | null | undefined): string {
  return neutralizeSpreadsheetFormula(cell(value));
}

/** Export known integers without formula neutralization so ordinalWeek -1 round-trips. */
function exportNumericCell(value: number | null | undefined): string {
  if (value == null) return '';
  return String(value);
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
    'online',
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
    '-1',
    '2027-09-07',
    '',
    'lodge-notice',
    'unverified',
    '',
    'offline',
    'Notice posted in the lodge (template only)',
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
      exportTextCell(event.id),
      exportTextCell(event.title),
      exportTextCell(event.description),
      exportTextCell(event.category),
      exportTextCell(event.origin),
      exportTextCell(event.startDate),
      exportTextCell(event.endDate),
      exportTextCell(event.timeKnown),
      exportTextCell(event.startTime),
      exportTextCell(event.endTime),
      exportTextCell(event.location),
      exportTextCell(event.repeats),
      exportTextCell(event.repeatUntil),
      exportNumericCell(event.weekday),
      exportNumericCell(event.ordinalWeek),
      exportTextCell((event.exceptionDates ?? []).join(', ')),
      exportTextCell(event.sourceUrl),
      exportTextCell(event.sourceType),
      exportTextCell(event.verificationStatus),
      exportTextCell(event.verifiedDate),
      exportTextCell(event.sourceMedium),
      exportTextCell(event.sourceAttribution),
    ]);
  }
  return stringifyCsv(rows);
}

function isPublicStatus(status: EventPublicationStatus): boolean {
  return status === 'published' || status === 'cancelled';
}

function isOfficial(origin: string, category: string): boolean {
  return origin === 'lodge-official' || category === 'official';
}

function materialSnapshot(input: {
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
  exceptionDates?: string[];
  sourceUrl?: string | null;
  sourceType?: string | null;
  sourceMedium?: string | null;
  sourceAttribution?: string | null;
}): string {
  return JSON.stringify({
    title: input.title.trim(),
    description: input.description.trim(),
    category: input.category,
    origin: input.origin,
    startDate: input.startDate,
    endDate: normalizeNullable(input.endDate),
    timeKnown: input.timeKnown,
    startTime: input.timeKnown ? normalizeNullable(input.startTime) : null,
    endTime: input.timeKnown ? normalizeNullable(input.endTime) : null,
    location: normalizeNullable(input.location),
    repeats: input.repeats,
    repeatUntil: input.repeats === 'none' ? null : normalizeNullable(input.repeatUntil),
    weekday: input.repeats === 'monthly-weekday' ? (input.weekday ?? null) : null,
    ordinalWeek: input.repeats === 'monthly-weekday' ? (input.ordinalWeek ?? null) : null,
    exceptionDates: normalizeExceptions(input.exceptionDates),
    sourceUrl: normalizeNullable(input.sourceUrl),
    sourceType: normalizeNullable(input.sourceType),
    sourceMedium: normalizeNullable(input.sourceMedium),
    sourceAttribution: normalizeNullable(input.sourceAttribution),
  });
}

/** A column absent from the file keeps the existing event's value (or none, for a new event). */
function withSourceColumns(row: CalendarCsvRowInput, existing: CalendarEventDoc | undefined): CalendarCsvRowInput {
  return {
    ...row,
    sourceMedium: row.sourceMedium === undefined ? (existing?.sourceMedium ?? null) : row.sourceMedium,
    sourceAttribution: row.sourceAttribution === undefined ? (existing?.sourceAttribution ?? null) : row.sourceAttribution,
  };
}

/** True when CSV content differs from the existing event in verification-material fields. */
export function hasMaterialVerificationChange(
  row: CalendarCsvRowInput,
  existing: CalendarEventDoc,
): boolean {
  return materialSnapshot(withSourceColumns(row, existing)) !== materialSnapshot(existing);
}

/**
 * Build a validated import payload.
 * Creates always draft + unverified. Updates preserve publication status.
 * Verified status is kept only for unchanged round-trips; material changes require re-verification.
 */
export function buildImportPayload(
  csvRow: CalendarCsvRowInput,
  existing: CalendarEventDoc | undefined,
): { payload?: CalendarEventInput; fieldErrors: FieldError[]; warnings: string[] } {
  const row = withSourceColumns(csvRow, existing);
  const warnings: string[] = [];
  const fieldErrors: FieldError[] = [];
  const status: EventPublicationStatus = existing?.status ?? 'draft';
  let verificationStatus: EventVerificationStatus = 'unverified';
  let verifiedDate: string | null = null;

  if (existing) {
    const materialChanged = hasMaterialVerificationChange(row, existing);
    if (existing.verificationStatus === 'verified' && !materialChanged) {
      verificationStatus = 'verified';
      verifiedDate = existing.verifiedDate ?? null;
      warnings.push('Unchanged verified fields: verification preserved for this round-trip update.');
      if (row.verificationStatus !== 'verified') {
        warnings.push(
          `CSV listed verification as ${row.verificationStatus}; preserved existing verified status because event content is unchanged.`,
        );
      }
    } else if (existing.verificationStatus === 'verified' && materialChanged) {
      if (isPublicStatus(existing.status) && isOfficial(existing.origin, existing.category)) {
        fieldErrors.push({
          field: 'verificationStatus',
          message:
            'Material changes to a verified public official event require re-verification in the editor. CSV cannot keep or grant verified status after those changes.',
        });
        return { fieldErrors, warnings };
      }
      verificationStatus = 'needs-review';
      verifiedDate = null;
      warnings.push(
        'Verified information or its source changed. Verification cleared to needs-review; re-verify in the editor after checking the source.',
      );
    } else if (row.verificationStatus === 'verified' && existing.verificationStatus !== 'verified') {
      warnings.push(
        'CSV asked for verified; import will not mark information verified. Use the editor after checking the source.',
      );
      verificationStatus =
        existing.verificationStatus === 'needs-review' ? 'needs-review' : 'unverified';
      verifiedDate = null;
    } else if (row.verificationStatus === 'needs-review') {
      verificationStatus = 'needs-review';
      verifiedDate = null;
      warnings.push('Verification set to needs-review from CSV.');
    } else if (row.verificationStatus === 'unverified') {
      verificationStatus = 'unverified';
      verifiedDate = null;
    } else {
      verificationStatus =
        existing.verificationStatus === 'needs-review' ? 'needs-review' : 'unverified';
      verifiedDate = null;
    }
  } else if (row.verificationStatus === 'verified') {
    warnings.push('New imports stay unverified even when CSV says verified.');
  } else if (row.verificationStatus === 'needs-review') {
    verificationStatus = 'needs-review';
  }

  if (fieldErrors.length) return { fieldErrors, warnings };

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
    sourceMedium: row.sourceMedium ?? null,
    sourceAttribution: row.sourceAttribution ?? null,
    verificationStatus,
    verifiedDate,
    // The related committee is chosen in the editor; a CSV update keeps it.
    groupId: existing?.groupId ?? null,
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
  const headerWarnings: string[] = [];
  let rows: string[][];
  try {
    rows = parseCsv(csvText);
  } catch (error) {
    return {
      headerErrors: [error instanceof Error ? error.message : 'Could not parse CSV.'],
      headerWarnings: [],
      rows: [],
    };
  }

  if (rows.length === 0) {
    return { headerErrors: ['CSV is empty.'], headerWarnings: [], rows: [] };
  }

  const { headers, records, malformedRowNumbers } = rowsToObjects(rows);
  const normalizedHeaders = headers.map((header) => header.trim());

  const blankHeaders = normalizedHeaders.filter((header) => !header);
  if (blankHeaders.length) {
    headerErrors.push('Header row contains blank column names.');
  }

  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const header of normalizedHeaders) {
    if (!header) continue;
    if (seen.has(header)) duplicates.push(header);
    else seen.add(header);
  }
  if (duplicates.length) {
    headerErrors.push(`Duplicate headers: ${[...new Set(duplicates)].join(', ')}.`);
  }

  const missing = CALENDAR_CSV_COLUMNS.filter(
    (column) => !CALENDAR_CSV_OPTIONAL_COLUMNS.includes(column) && !normalizedHeaders.includes(column),
  );
  if (missing.length) {
    headerErrors.push(`Missing required columns: ${missing.join(', ')}.`);
  }

  const unknown = normalizedHeaders.filter(
    (header) => header && !(CALENDAR_CSV_COLUMNS as readonly string[]).includes(header),
  );
  if (unknown.length) {
    headerWarnings.push(`Unknown columns will be ignored: ${unknown.join(', ')}.`);
  }

  // Structural header problems block the whole import preview of data rows.
  if (headerErrors.length) {
    return { headerErrors, headerWarnings, rows: [] };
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

  for (const lineNumber of malformedRowNumbers) {
    previewRows.push({
      rowNumber: lineNumber,
      included: false,
      imported: false,
      operation: 'skip',
      title: `(row ${lineNumber})`,
      startDate: '',
      raw: {},
      fieldErrors: [
        {
          field: '_form',
          message: `Row has ${rows[lineNumber - 1]?.length ?? 0} columns; expected ${normalizedHeaders.length}. Import will not pad or truncate.`,
        },
      ],
      warnings: [],
      touchesPublic: false,
    });
  }

  // Map records back to line numbers: rowsToObjects skipped malformed and empty rows.
  let recordIndex = 0;
  for (let index = 1; index < rows.length; index += 1) {
    const lineNumber = index + 1;
    if (malformedRowNumbers.includes(lineNumber)) continue;
    const rawRow = rows[index]!;
    const empty = rawRow.every((value) => !String(value).trim());
    if (empty) continue;
    const record = records[recordIndex++];
    if (!record) continue;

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
    keyRows.push(lineNumber);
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
      rowNumber: lineNumber,
      included: allErrors.length === 0 && Boolean(built.payload),
      imported: false,
      operation: allErrors.length || !built.payload ? 'skip' : operation,
      eventId: row.eventId,
      title: row.title || `(row ${lineNumber})`,
      startDate: row.startDate,
      raw: record,
      parsed: row,
      payload: built.payload,
      fieldErrors: allErrors,
      warnings: allWarnings,
      existing,
      touchesPublic,
    });
  }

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

  previewRows.sort((a, b) => a.rowNumber - b.rowNumber);
  return { headerErrors, headerWarnings, rows: previewRows };
}

export function calendarCsvEnumerations() {
  return {
    timezone: EVENT_TIMEZONE,
    category: [...eventCategories],
    origin: [...eventOrigins],
    repeats: [...firestoreRepeatIntervals],
    sourceType: [...eventSourceTypes],
    sourceMedium: [...eventSourceMedia],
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
  const included = rows.filter((row) => row.included && !row.imported);
  const results: CalendarCsvImportResult['results'] = [];
  let succeeded = 0;
  let failed = 0;
  const skipped = rows.length - included.length;
  const batchSize = options.batchSize ?? CALENDAR_CSV_IMPORT_BATCH_SIZE;
  const pauseMs = options.pauseMs ?? CALENDAR_CSV_BATCH_PAUSE_MS;

  for (const row of rows) {
    if (!row.included || row.imported) {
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
