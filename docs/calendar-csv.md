# Calendar CSV format

Bulk import and export for Firestore calendar events on `/admin/calendar/`. The authoritative field contract is `calendarEventInputSchema` in `src/lib/events/validate.ts`, with column helpers in `src/lib/events/csv.ts`.

Timezone for all dates and times: **America/New_York**. Dates are ISO `YYYY-MM-DD`. Times are 24-hour `HH:MM`.

## Columns

| Column | Required | Notes |
| --- | --- | --- |
| `eventId` | No | Empty = create. Set to an exported id to update that event. Unknown ids are rejected (no client-chosen create ids). |
| `title` | Yes | 3–160 characters |
| `description` | Yes | 8–4000 characters. May contain commas and newlines when quoted. |
| `category` | Yes | `official` \| `social` \| `volunteer` \| `committee` |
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
| `ordinalWeek` | When `monthly-weekday` | `1`, `2`, `3`, `4`, or `-1` (last) |
| `exceptionDates` | No | Comma-separated `YYYY-MM-DD` values |
| `sourceUrl` | Conditional | `http://` or `https://` when schema rules require it |
| `sourceType` | No | `lodge-notice` \| `moose-international` \| `member-report` \| `independent-editor` \| `other` |
| `verificationStatus` | Yes on export | `unverified` \| `verified` \| `needs-review` — see import rules below |
| `verifiedDate` | Conditional | `YYYY-MM-DD` when verification is `verified` in the editor |

Publication `status` is **not** a CSV column. Creates always import as **draft**. Updates **preserve** the existing publication status. Use Publish (or bulk publish) as the authorized publication action.

## Import rules

- Parse in the browser (quoted fields, multiline descriptions, UTF-8 BOM, Excel CSV).
- Validate every included row through `calendarEventInputSchema`.
- New rows default to **draft** and **unverified**. CSV cannot auto-mark information verified.
- Updates never silently overwrite: preview shows create vs update, duplicates, and field errors; users exclude rows before import.
- Updating **published** or **cancelled** public events requires an explicit confirmation checkbox.
- Duplicate warnings: same title + startDate + startTime within the CSV, and against existing events.
- Partial failures are safe to retry: successful rows are unmarked in the preview; failed rows keep their `eventId` when known.
- Processing is bounded (small batches with a short pause) for Firestore Spark quotas.
- Election-related listings remain on publication hold — do not invent election dates in CSV files.
- Not supported: AI extraction, Facebook scraping, native XLSX, or PDF parsing.

## Export rules

- Exports include `eventId` so a round-trip update works.
- Cell values that look like spreadsheet formulas (`=`, `+`, `-`, `@`, leading tab/CR) are prefixed with `'` to prevent formula injection when opened in Excel or Sheets.

## Template

Use **Download CSV template** on Calendar Administration. Example rows are labeled as template-only and must not be treated as production seed data.

## ChatGPT / generator prompt sketch

When asking a model to produce a compatible file:

> Produce a UTF-8 CSV with a header row exactly matching: eventId,title,description,category,origin,startDate,endDate,timeKnown,startTime,endTime,location,repeats,repeatUntil,weekday,ordinalWeek,exceptionDates,sourceUrl,sourceType,verificationStatus,verifiedDate. Use America/New_York, ISO dates, 24-hour times. Leave eventId blank for creates. Set verificationStatus to unverified. Do not invent lodge election dates. Quote fields that contain commas or newlines.

## Related code

- Parser: `src/lib/csv.ts`
- Calendar CSV contract: `src/lib/events/csv.ts`
- Schema: `src/lib/events/validate.ts`
- Admin UI: `src/pages/admin/calendar/index.astro`, `src/scripts/admin-calendar.ts`
