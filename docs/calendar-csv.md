# Calendar CSV format

Bulk import and export for Firestore calendar events on `/admin/calendar/`. The authoritative field contract is `calendarEventInputSchema` in `src/lib/events/validate.ts`, with column helpers in `src/lib/events/csv.ts`.

Timezone for all dates and times: **America/New_York**. Dates are ISO `YYYY-MM-DD`. Times are 24-hour `HH:MM`.

## Columns

| Column | Required | Notes |
| --- | --- | --- |
| `eventId` | No | Empty = create. Set to an exported id to update that event. Unknown ids are rejected (no client-chosen create ids). |
| `title` | Yes | 3–160 characters |
| `description` | Yes | 8–4000 characters. May contain commas and newlines when quoted. |
| `category` | Yes | `official` \| `social` \| `volunteer` \| `committee` \| `other` (an event that fits none of the others) |
| `origin` | Yes | `lodge-official` \| `independent` \| `member-reported` |
| `startDate` | Yes | `YYYY-MM-DD` |
| `endDate` | No | `YYYY-MM-DD` or empty |
| `timeKnown` | Yes | `true` / `false` (also accepts `1`/`0`, `yes`/`no`) |
| `startTime` | When `timeKnown` | `HH:MM` 24-hour; leave empty when time is unknown |
| `endTime` | No | `HH:MM` 24-hour |
| `location` | No | Max 240 characters |
| `repeats` | Yes | `none` \| `weekly` \| `monthly` \| `monthly-weekday` |
| `repeatUntil` | When recurring | `YYYY-MM-DD` |
| `weekday` | When `monthly-weekday` | `0` (Sunday) … `6` (Saturday) |
| `ordinalWeek` | When `monthly-weekday` | `1`, `2`, `3`, `4`, or `-1` (last). Exported as a bare integer so `-1` round-trips. |
| `exceptionDates` | No | Comma-separated `YYYY-MM-DD` values |
| `sourceUrl` | Conditional | `http://` or `https://`. Required for an online source when attribution is required (verified events, and official events that are published or cancelled). Leave blank for an offline source or direct confirmation; never make one up. |
| `sourceType` | No | `lodge-notice` \| `moose-international` \| `member-report` \| `independent-editor` \| `other` |
| `verificationStatus` | Yes on export | `unverified` \| `verified` \| `needs-review` — see import rules below |
| `verifiedDate` | Conditional | `YYYY-MM-DD` when verification is `verified` in the editor; never later than today in America/New_York |
| `sourceMedium` | Optional column | `online` (default) \| `offline` \| `direct-confirmation` |
| `sourceAttribution` | Optional column | 3–240 characters describing an offline source or direct confirmation, for example "Notice posted in the lodge". No email addresses or phone numbers. Required instead of a link when the medium is `offline` or `direct-confirmation` and attribution is required. |

`sourceMedium` and `sourceAttribution` may be omitted from older files. When either column is missing, an update keeps the event's existing value.

Publication `status` is **not** a CSV column. Creates always import as **draft**. Updates **preserve** the existing publication status. Use Publish (or bulk publish) as the authorized publication action.

## Header and row structure

- **Blocking errors:** empty file, parse failure, blank header names, **missing** required columns, **duplicate** headers. These stop the import preview of data rows.
- **Nonblocking warnings:** unknown columns are listed and ignored; import can continue.
- **Malformed rows:** a data row whose column count does not match the header is rejected. The importer does **not** pad or truncate cells (which could silently misalign updates).

## Import rules

- Parse in the browser (quoted fields, multiline descriptions, UTF-8 BOM, Excel CSV). File read, existing-event retrieval, and preview generation run under the shared admin operation lock.
- Validate every included row through `calendarEventInputSchema`.
- New rows default to **draft** and **unverified**. CSV cannot auto-mark information verified.
- **Verification on updates:**
  - Unchanged round-trip of a verified event **preserves** `verified` / `verifiedDate`.
  - Material changes to verified content or its source (title, description, schedule, location, recurrence, source URL/type/medium/attribution, origin, category, etc.) clear verification to **needs-review** and explain that in the preview.
  - Material changes to a **verified public official** event are **blocked** — re-verify in the editor; CSV cannot keep or grant verified status after those changes.
- Updates never silently overwrite: preview shows create vs update, duplicates, field errors, and verification resolution; users exclude rows before import.
- Updating **published** or **cancelled** public events requires an explicit confirmation checkbox. That checkbox resets whenever a new file is loaded or the set of included public rows changes.
- Duplicate warnings: same title + startDate + startTime within the CSV, and against existing events.
- Partial failures are safe to retry: succeeded rows are marked imported and cannot be reselected; failed rows keep a human-readable reason and stay available for retry. Committed success/failure counts remain visible even if list refresh fails.
- Processing is bounded (small batches with a short pause) for Firestore Spark quotas.
- Do not import election schedules, nominations, open positions, candidate information, or election results.
- Not supported: AI extraction, Facebook scraping, native XLSX, or PDF parsing.

## Export rules

- Exports include `eventId` so a round-trip update works.
- Free-text cells that look like spreadsheet formulas (`=`, `+`, `-` on non-integer text, `@`, leading tab/CR) are prefixed with `'` to prevent formula injection.
- Known numeric fields (`weekday`, `ordinalWeek`) export as bare integers so values like `-1` survive export/reimport without weakening text formula protection.

## Template

Use **Download CSV template** on Calendar Administration. Example rows are labeled as template-only and must not be treated as production seed data. The monthly-weekday example uses `ordinalWeek=-1` (last).

## ChatGPT / generator prompt sketch

When asking a model to produce a compatible file:

> Produce a UTF-8 CSV with a header row exactly matching: eventId,title,description,category,origin,startDate,endDate,timeKnown,startTime,endTime,location,repeats,repeatUntil,weekday,ordinalWeek,exceptionDates,sourceUrl,sourceType,verificationStatus,verifiedDate,sourceMedium,sourceAttribution. Every data row must have the same number of columns as the header. Use America/New_York, ISO dates, 24-hour times. Leave eventId blank for creates. Set verificationStatus to unverified for new rows. Use sourceMedium online with a real sourceUrl, or offline with sourceUrl blank and a short sourceAttribution describing where the information came from; never invent a URL. For monthly-weekday last-week patterns use ordinalWeek -1. Do not include election schedules, nominations, open positions, candidates, or results. Quote fields that contain commas or newlines.

## Related code

- Parser: `src/lib/csv.ts`
- Calendar CSV contract: `src/lib/events/csv.ts`
- Schema: `src/lib/events/validate.ts`
- Admin UI: `src/pages/admin/calendar/index.astro`, `src/scripts/admin-calendar.ts`
