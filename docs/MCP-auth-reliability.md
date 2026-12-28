# MCP authentication reliability

This note records the investigation of repeated ChatGPT sign-in prompts after production MCP testing of [PR #63](https://github.com/hyperfocus/1907.fyi/pull/63) and [PR #64](https://github.com/hyperfocus/1907.fyi/pull/64). It does not change calendar or volunteer records.

## Observed production behaviour

After the search-fix deploy, independent ChatGPT testing confirmed published calendar access, recurring-event expansion, authorized draft access and volunteer opportunity access. The same session also saw:

- about five sign-in prompts;
- initial requests taking more than 30 seconds;
- ChatGPT reporting `Authentication for 1907.fyi was requested and accepted. Retry this tool call now.`;
- a later retry succeeding;
- later requests completing in about 700 milliseconds with no further sign-in.

## Production evidence gathered on 28 December 2026

Cloud Logging was not readable from this workstation: `gcloud` was not installed and no Google credentials were present. The measurements below are from the public Cloud Run URLs and from GitHub Actions.

| Check | Result |
| --- | --- |
| `GET /health` on `mcp` | `commit` `e9cde5ce5f49bb34037b8c8363edbd0094410c24`, revision `mcp-00006-rrj` |
| `GET /health` on `mcp-auth` | same commit, revision `mcp-auth-00006-5pd` |
| Firebase MCP dispatch `52152220798` | `deployed=true`, kill switch off, writes on, min instances 0, max 2 |
| First `mcp` `/health` after idle | 5.356 s, later 4.405 s |
| First `mcp-auth` `/health` after idle | 5.056 s |
| Later warm `/health` | about 0.09–0.34 s |
| Warm `POST /mcp` with an invalid bearer token | 0.32–0.95 s, HTTP 401. This matches the later ~700 ms ChatGPT calls and shows that a warm token check already introspects `mcp-auth`. |
| Invalid-token `POST /mcp` immediately after both services cold-started | 1.373 s, HTTP 401 |
| Concurrent invalid-token `POST /mcp` | five HTTP 401 responses, no 5xx |
| Unauthenticated `POST /mcp-auth/introspect` | HTTP 401 in 0.593 s |
| Unknown refresh token | HTTP 400 `invalid_grant` in 0.614 s |
| Alternate Cloud Run hostnames | HTTP 421 `invalid_host`, as designed |

The 5.356 s first health response is a cold start of the current image. Local import timing on this workstation, which is not Cloud Run, was about 1.5 s for `firebase-admin` modules alone. Cloud Run still scales to zero. That latency is real. It is not, by itself, proof that cold start caused the sign-in loop.

A 30-second Cloud Run timeout on `mcp-auth` remains possible under a slower start, but this workstation did not observe a 30-second public request.

## Root cause

On `main` at `e9cde5c`, `mcp` introspected every bearer token at `mcp-auth` with a 5-second timeout. Any thrown error from that call, including a timeout, network failure or HTTP 503, was converted into HTTP 401 `invalid_token` with a `WWW-Authenticate` challenge. The previous guard treated every non-`OAuthError` as `The token could not be verified.`

ChatGPT starts OAuth when it receives that challenge. After the member approved the connection, a retry that again failed introspection for a transient reason produced another challenge. The observed "authentication accepted, retry" message matches that loop. A new approval also revokes the previous grant for the same ChatGPT client, so a later retry with the earlier token would fail even after a successful login.

RFC 7662 already distinguishes the two cases: an unknown or expired token is HTTP 200 with `active: false`. An HTTP error from `/introspect` is not a verdict on the member's token. `mcp-auth` already returns 503 when introspection itself throws.

Cold start can trigger the timeout. A later idle probe measured `mcp-auth` `/health` at 5.056 s, which is already longer than the previous 5-second introspection timeout. An authenticated `/mcp` call that has to wake `mcp-auth` can therefore abort introspection even when the member's token is valid. The verified defect is the misclassification of that abort as a login challenge. Raising `min-instances` is not required to stop the false challenge.

Token persistence, refresh rotation and permission checks were reviewed in code and unit tests. Refresh-token replay still revokes the grant, which is intentional. No production log line was available to show that ChatGPT retried a spent refresh token.

## Remediation

- Treat only a judged token failure as HTTP 401. Timeouts, network errors and non-success introspection responses return HTTP 503 `temporarily_unavailable` with `Retry-After: 2` and no `WWW-Authenticate` challenge.
- Validate every successful `/introspect` body before using it. `active: false` remains an inactive token. An active token must include boolean `active: true` plus `grantId`, `memberUid` and a finite `exp`. Invalid JSON, null, arrays, empty objects, a missing or non-boolean `active` field, and missing or incorrectly typed required claims are `invalid_response`. Those failures retry once and then return HTTP 503, never a login challenge, and never grant access.
- Wait up to 15 seconds for introspection, retry once, and share one in-flight Google identity-token client across concurrent requests.
- Share one in-flight Firebase session when concurrent tool calls first open the same grant.
- Log structured outcomes and durations for `/mcp` authentication, `/introspect` and `/token`. Logs still omit tokens, codes and event bodies.
- Keep missing, invalid, expired, revoked and wrong-audience tokens on the existing 401 path. Keep scope checks, Firestore rules, kill switches and host checks unchanged.
- Leave Cloud Run at min instances 0, max 2, request billing. This change adds no always-on instance cost.

## Local validation

Recorded after the code change on this branch. GitHub Actions remains the authoritative full regression.

- `npm run typecheck --prefix services/mcp`: passed
- `npm test --prefix services/mcp`: 106 passed, including introspection retry, timeout, false-challenge tests, and fail-closed validation of malformed HTTP 200 `/introspect` bodies
- `npm test`: 922 passed
- `npm run lint`: passed
- `npm run check`: 0 errors
- MCP calendar and volunteer emulator tests: 27 passed when the hook timeout was raised for this slow workstation. The default `npm run test:mcp` timed out in the calendar `beforeAll` on both this branch and unmodified `main`, so that local timeout is a workstation limit rather than a regression.
- Follow-up validation of malformed `/introspect` HTTP 200 bodies: `npm run typecheck --prefix services/mcp` passed; `npm test --prefix services/mcp` passed 106 tests; calendar recurrence and volunteer helper tests passed. A later `npm run test:mcp` on this workstation failed with a JavaScript heap out-of-memory error, so GitHub Actions remains the authoritative emulator run.
- `tests/rules/mcp-calendar.test.ts`: 17 passed
- `tests/rules/mcp-volunteer.test.ts`: 12 passed

The emulator runs used `demo-1907-fyi` only. No production records were read or written.
