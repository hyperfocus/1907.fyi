# MCP calendar search fix and security validation

This review covers the ChatGPT calendar tools in `services/mcp`: `search_calendar`, `create_event_draft`, `update_event_draft` and `request_publication`. It uses the service code, `firestore.rules`, unit tests and emulator tests. It does not use production calendar records, and it does not claim that a live ChatGPT session or a provisioned Cloud Run deployment was re-tested.

Status labels:

- **Verified and enforced** — the control exists in server or rules code and an automated test exercises it.
- **Remediated** — a confirmed defect or unnecessary exposure was fixed in this change.
- **Not applicable** — the control does not apply to this opaque-token design.
- **Unable to verify** — the check needs a provisioned environment or a live client that this repository does not run here.

## Recurring event search

**Root cause.** `search_calendar` kept any event whose start date and series end overlapped the requested range. It then filled `occurrences` by filtering expanded dates. A first-Tuesday and third-Tuesday membership meeting both span February 2027, so a search for 3 February 2027 returned both records with empty `occurrences` arrays. `count` used that unfiltered list.

A second defect sat behind the same path: occurrence expansion reused the website display helper, which stops after 24 dates (`expandDates`) or 52 dates (`expandRecurrence`). A long weekly series could omit later valid dates, including dates inside a 400-day search.

**Remediation.** Search now expands the stored recurrence rule, including exceptions, monthly weekday patterns, last-weekday patterns and America/New_York calendar dates, with a search-only expansion cap high enough for the 400-day window. An event is returned only when an occurrence start, or a one-time multi-day span, overlaps the inclusive range. `count` is the length of that filtered list. Recurring definitions and valid occurrence starts are unchanged.

Isolated fixtures cover 2, 3, 16 and 26 February 2027, plus weekly, monthly, last-weekday, excluded dates, multi-day events, series boundaries and daylight-saving calendar dates.

## Permission matrix

| Operation | Unauthenticated | `calendar.read` | `calendar.read` + `calendar.draft` | Notes |
| --- | --- | --- | --- | --- |
| Call `/mcp` | Denied | Allowed | Allowed | Missing, unknown, expired, revoked and wrong-resource tokens are refused. |
| `search_calendar` published/cancelled | Denied | Allowed | Allowed | Kill switch and a lost event-publisher/administrator role deny the read. |
| `search_calendar` with `includeDrafts` | Denied | Denied | Allowed | Draft scope required in the tool and in `firestore.rules`. |
| Read a draft by id | Denied | Denied | Allowed | Object-level rules, not the review URL, decide access. |
| `create_event_draft` | Denied | Denied | Allowed while writes are enabled | Always stored as `draft` and `unverified`. |
| `update_event_draft` | Denied | Denied | Drafts only | Published and cancelled events return `not_a_draft`. |
| `request_publication` | Denied | Denied | Drafts only | Sets `needs-review`. Does not publish. |
| Publish, cancel, delete, archive | Denied | Denied | Denied | No tool exists. Rules refuse MCP status changes and deletes. |
| Mark `verified` or set `verifiedDate` | Denied | Denied | Denied | Schema and rules both refuse it. |
| Write another collection | Denied | Denied | Denied | MCP principal has no profile, volunteer, announcement or Storage rights unless separately scoped. |
| Open `/admin/calendar/?edit=` | Denied without a website session | Denied without an event role | Website session still required | The URL is not a credential. |

Volunteer tools are out of scope for this change. They keep their own scopes.

## Security controls

### Authentication and authorization

| Control | Status | Evidence |
| --- | --- | --- |
| Missing bearer token | Verified and enforced | Resource HTTP test expects 401. |
| Unknown or invalid access token | Verified and enforced | Resource HTTP test expects 401. |
| Expired access token | Verified and enforced | Auth introspection marks tokens inactive after 15 minutes. Resource HTTP test treats an inactive introspection result as 401. |
| Revoked grant | Verified and enforced | Resource test and emulator test fail the next call after revoke. Introspection is uncached. |
| Wrong resource / audience | Verified and enforced | Resource test refuses a token whose introspected resource is not this MCP endpoint. |
| Token issuer | Not applicable | Access tokens are opaque server-side records, not JWTs. The resource server accepts only tokens that this issuer introspects as active. |
| Public calendar vs draft access | Verified and enforced | Read-only rules allow published/cancelled gets and deny draft gets. `includeDrafts` requires `calendar.draft`. |
| Draft create, edit and review permissions | Verified and enforced | Tools require `calendar.draft`. Rules require `mcpCalendarDrafter()`, current event-manager role and `writesEnabled`. |
| Least privilege / no calendar role | Verified and enforced | Member and volunteer-organizer roles fail MCP calendar reads and writes. |
| Direct HTTP calls that skip ChatGPT | Verified and enforced | `/mcp` still requires a valid bearer token, allowed host and allowed origin. Tool handlers re-check scopes. |
| Draft access without permission | Verified and enforced | Rules deny draft reads to a read-only MCP principal and to signed-out website readers. |
| Object-level authorization by id | Verified and enforced | `get` on `calendarEvents/{id}` uses the same status and scope rules as list. Knowing an id is not enough. |
| Role removed after connect | Verified and enforced | Emulator test demotes the member and the next search is `permission_denied`. |

### Calendar write restrictions

| Control | Status | Evidence |
| --- | --- | --- |
| Cannot publish | Verified and enforced | `request_publication` leaves `status: draft`. Rules refuse MCP writes that are not drafts. |
| Cannot modify published or cancelled events | Verified and enforced | Service returns `not_a_draft`. Rules require draft before and after. |
| Cannot delete or cancel | Verified and enforced | `allow delete: if false`. No cancel tool. Cancellation fields are not in the draft schema. |
| Cannot set `verified` | Verified and enforced | Tool schema accepts only `unverified` or `needs-review`. Rules refuse `verified` and a non-null `verifiedDate`. |
| Cannot escalate its own permissions | Verified and enforced | MCP uid is excluded from `signedIn()` / `isSelf()`. No self-service role write. |
| Cannot modify unrelated collections | Verified and enforced | Existing MCP calendar rules tests cover isolation from profiles and other member data. |
| Cannot create election content | Verified and enforced | Service election filter, rules text match, and emulator refusal of a candidate-forum title. |
| Unsupported fields | Verified and enforced | Update `changes` is strict. Create ignores unknown keys such as `status` and still writes a draft. |

### Administrative review URLs

| Control | Status | Evidence |
| --- | --- | --- |
| Admin page requires a website session and event role | Verified and enforced | Browser tests deny `/admin/calendar/` to signed-out visitors, members and volunteer organizers. |
| URL or event id does not grant Firestore access | Verified and enforced | Draft documents are unreadable without manager or MCP draft rights. |
| Public search omits unnecessary admin metadata | Remediated | Search now returns `reviewUrl` only for drafts when the connection has `calendar.draft`. |
| Editorial workflow preserved | Remediated | Create, update and `request_publication` still return the editor link. |

### Concurrency and idempotency

| Control | Status | Evidence |
| --- | --- | --- |
| Stale `expectedVersion` rejected | Verified and enforced | Emulator test and rules test. |
| Version changes after a successful update | Verified and enforced | Emulator test reads the new audit id. |
| Concurrent edits cannot silently overwrite | Verified and enforced | Emulator races: one winner, one conflict. |
| Same idempotency key does not duplicate | Verified and enforced | Create and update retries replay. |
| Same key with a different payload | Verified and enforced | Returns `conflict`. |
| Authorization before a cached idempotent result | Remediated / verified | Replay still runs `requireWrites` and Firestore reads as the current principal. Emulator test: retrying the original create key after `writesEnabled` is false returns `permission_denied`, not the cached draft. |
| Duplicate detection and `confirmDistinct` | Verified and enforced | Emulator test. Duplicate matching now uses the full search expansion, so a later occurrence of a long series can still match. |
| Publication review cannot publish | Verified and enforced | Emulator test: `published: false`, status remains draft. |

### Data exposure and operational security

| Control | Status | Evidence |
| --- | --- | --- |
| Responses omit credentials and tokens | Verified and enforced | Tool results are event summaries. Auth store keeps token hashes only. |
| Logs omit tokens and event bodies | Verified and enforced | Error logs record `error.message` only. Startup logs port and kill-switch flags. |
| Input schemas and 400-day search limit | Verified and enforced | Zod shapes and `searchCalendar` range check. |
| Rate limiting | Verified and enforced | In-memory limiter unit test; resource server applies IP and grant limits. Fleet-wide limits remain per instance, as documented. |
| Audit logging | Verified and enforced | Each MCP write stores `via: 'mcp'` and `previousAuditId`. Emulator test checks the audit chain. |
| No new tools or permissions | Verified and enforced | Tool list unchanged. |

## Remaining risks and limitations

- The search fix landed on `main` in PR #63, but the production MCP Cloud Run service was not updated by that merge. See [MCP-production-recurrence.md](MCP-production-recurrence.md).
- Rate limits are per Cloud Run instance. Two instances double the documented ceiling.
- A revocation that lands during an in-flight write can still let that one write finish. The next call fails.
- Search expansion is capped at 2,000 generated dates. A pathological series longer than that sets `occurrencesTruncated`.
- Volunteer search still uses its own date filter. This change does not alter volunteer tools.
- `/admin/calendar/` is a static page. Its denial screen is not the security boundary; Firestore rules are.
- `editableByChatGPT` is informational. Authorization does not read that flag.

## Local validation

Executed on this branch:

- `npm test --prefix services/mcp`: 79 passed
- `npm run typecheck --prefix services/mcp`: passed
- `npx vitest run tests/events-recurrence.test.ts`: 9 passed
- `npm test`: 917 passed
- `npm run lint`: passed
- MCP calendar emulator file `src/e2e.emulator.test.ts`: 20 passed, including the February 2027 membership-meeting searches and the writes-disabled idempotency retry
- MCP volunteer emulator file: 5 passed
- `tests/rules/mcp-calendar.test.ts` and `tests/rules/mcp-volunteer.test.ts`: 29 passed

The full `npm run test:rules` suite ran out of memory on this workstation after 199 passing tests. That local failure was an emulator crash, not an assertion failure in the MCP calendar rules. GitHub Actions remains the authoritative full-suite run.

Emulator tests use `demo-1907-fyi` only.
