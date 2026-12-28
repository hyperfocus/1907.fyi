# MCP authentication reliability

This note is the authoritative record of repeated ChatGPT sign-in prompts after production MCP testing of [PR #63](https://github.com/hyperfocus/1907.fyi/pull/63) and [PR #64](https://github.com/hyperfocus/1907.fyi/pull/64). It consolidates the evidence from [PR #65](https://github.com/hyperfocus/1907.fyi/pull/65) and [PR #66](https://github.com/hyperfocus/1907.fyi/pull/66), and the later production check after those pull requests merged. It does not change calendar or volunteer records.

## Observed production behaviour

After the search-fix deploy, independent ChatGPT testing confirmed published calendar access, recurring-event expansion, authorized draft access and volunteer opportunity access. The same session also saw:

- about five sign-in prompts;
- initial requests taking more than 30 seconds;
- ChatGPT reporting `Authentication for 1907.fyi was requested and accepted. Retry this tool call now.`;
- a later retry succeeding;
- later requests completing in about 700 milliseconds with no further sign-in.

## Production evidence

Cloud Run request logs, application logs and `mcp-auth` Firestore metadata were read on 28 December 2026. Token hashes, member identifiers and request bodies were not copied into this note. A first workstation pass could not read Cloud Logging because `gcloud` was not installed; later measurements used the production services and GitHub Actions.

| Item | Value |
| --- | --- |
| MCP commit at investigation | `e9cde5ce5f49bb34037b8c8363edbd0094410c24` |
| Cloud Run `mcp` | revision `mcp-00006-rrj`, 100% traffic |
| Cloud Run `mcp-auth` | revision `mcp-auth-00006-5pd`, 100% traffic |
| Scaling | min instances 0, max 2, concurrency 20, 1 CPU, 512 MiB, CPU throttling, startup CPU boost |
| Timeouts | `mcp` 60s, `mcp-auth` 30s |
| ChatGPT endpoint | `https://mcp-314903008502.us-central1.run.app/mcp` |
| Firebase MCP dispatch `52152220798` | `deployed=true`, kill switch off, writes on |

Public probes from that investigation:

| Check | Result |
| --- | --- |
| First `mcp` `/health` after idle | 5.356 s, later 4.405 s |
| First `mcp-auth` `/health` after idle | 5.056 s |
| Later warm `/health` | about 0.09–0.34 s |
| Warm `POST /mcp` with an invalid bearer token | 0.32–0.95 s, HTTP 401 |
| Warm `POST /mcp` 200 median in the sampled window | 0.777 s |
| Concurrent invalid-token `POST /mcp` | five HTTP 401 responses, no 5xx |
| Unauthenticated `POST /mcp-auth/introspect` | HTTP 401 in 0.593 s |
| Unknown refresh token | HTTP 400 `invalid_grant` in 0.614 s |
| Alternate Cloud Run hostnames | HTTP 421 `invalid_host`, as designed |

Logged HTTP durations did not show a single `/mcp` request lasting 30 seconds. Cold first requests were about 4 to 7 seconds. Cold starts are real. They are not the whole cause of the sign-in loop.

## Two independent causes

### 1. Transient introspection failures were returned as login challenges

On `e9cde5c`, `mcp` introspected every bearer token at `mcp-auth` with a 5-second timeout. Any thrown error from that call, including a timeout, network failure or HTTP 503, was converted into HTTP 401 `invalid_token` with a `WWW-Authenticate` challenge.

On 2026-12-27 at 16:26:41 UTC, three concurrent `POST /mcp` requests arrived after a valid token had been issued. Two `mcp` instances started, then `mcp-auth` started. `/introspect` took 5.262 seconds. Application logs recorded `token verification failed The operation was aborted due to timeout`. The three MCP requests returned 401 after 8.878s, 9.864s and 5.007s. The member authorized again at 16:27:20 UTC.

RFC 7662 already distinguishes the two cases: an unknown or expired token is HTTP 200 with `active: false`. An HTTP error from `/introspect` is not a verdict on the member's token. A later idle probe measured `mcp-auth` `/health` at 5.056 s, already longer than the previous 5-second timeout. The verified defect was the misclassification of that abort as a login challenge. Raising `min-instances` is not required to stop it.

A successful HTTP 200 `/introspect` body was previously cast to the expected shape without validation. A malformed body could be treated as an inactive token and trigger another 401 challenge. That follow-up is part of the accepted PR #65 change.

### 2. ChatGPT stopped requesting `offline_access`

On 2026-12-25 ChatGPT requested `calendar.read calendar.draft offline_access`. Those grants received refresh tokens. Hourly `POST /token` calls then succeeded, including cold starts of about 4 to 7 seconds, until the member disconnected on 2026-12-26.

From 2026-12-27 onward every recorded `/authorize` request omitted `offline_access`. Examples:

- 2026-12-27: `calendar.draft calendar.read`
- 2026-12-28 13:12 UTC: `calendar.read volunteer.draft calendar.draft volunteer.read`

The authorization server issues a refresh token only when the grant includes `offline_access`. Grants created on 2026-12-27 and 2026-12-28 stored only access tokens. Access tokens last 15 minutes. After that, introspection correctly reports the token inactive and `/mcp` returns 401, so ChatGPT starts a new sign-in. Later 401s on 2026-12-28 at 14:34 UTC arrived more than 15 minutes after the 13:14 UTC token issue, with `/introspect` itself returning 200.

The server rule that requires `offline_access` before issuing a refresh token did not change between those deployments. ChatGPT simply stopped requesting that scope. This expiry path is independent of the cold-start misclassification.

## ChatGPT refresh-token capability

Checked on 28 December 2026:

- ChatGPT's Client ID Metadata Document at `https://chatgpt.com/oauth/client.json` lists `grant_types` including `authorization_code` and `refresh_token`.
- Production already used that grant: ChatGPT stored the 25 December refresh tokens and renewed access about hourly until disconnect.
- OpenAI's plugin authentication documentation states that access and refresh tokens may expire or rotate while a connection is in use.
- This workstation cannot complete a live ChatGPT consent flow, so it cannot watch ChatGPT store a newly issued refresh token. The production record already shows that ChatGPT accepts, stores and uses refresh tokens when the token response includes them. The token response also returns the granted `scope`, which RFC 6749 requires when the issued scope differs from the request.

## Protocol compliance

- RFC 6749 section 1.5 leaves refresh-token issuance to the authorization server. Section 3.3 lets the authorization server change the requested scope and requires the token response to name the granted scope. This service already returns `scope`.
- OAuth 2.1 and the MCP authorization specification require PKCE, short-lived access tokens, and refresh-token rotation for public clients. Access tokens stay at 15 minutes. Refresh tokens still rotate, replay of a spent refresh token still revokes the grant, idle refresh tokens still expire after 30 days, and a grant still ends after 90 days.
- MCP clients select scopes from the `WWW-Authenticate` challenge or from protected-resource metadata. Production already advertised `offline_access`, and ChatGPT still omitted it from 27 December. Relying on ChatGPT to request the scope again is therefore not a sufficient fix.
- `offline_access` is a connection lifetime permission, not a calendar or volunteer permission. Offering it does not expand `calendar.*` or `volunteer.*`. Role checks still drop scopes the member cannot use.
- Consent shows **Stay connected** and lets the member uncheck it. A refresh token is issued only when that permission is approved. A client whose metadata does not list `refresh_token` is not offered the permission.
- Extending access-token lifetime would hide expiry without restoring refresh. That is not the remediation.

## Remediation retained from PR #65

These accepted changes stay in force:

- Treat only a judged token failure as HTTP 401. Timeouts, network errors and non-success introspection responses return HTTP 503 `temporarily_unavailable` with `Retry-After: 2` and no `WWW-Authenticate` challenge.
- Validate every successful `/introspect` body before using it. `active: false` remains an inactive token. An active token must include boolean `active: true` plus `grantId`, `memberUid` and a finite `exp`. Invalid JSON, null, arrays, empty objects, a missing or non-boolean `active` field, and missing or incorrectly typed required claims are `invalid_response`. Those failures retry once and then return HTTP 503, never a login challenge, and never grant access.
- Wait up to 15 seconds for introspection, retry once, and share one in-flight Google identity-token client across concurrent requests.
- Share one in-flight Firebase session when concurrent tool calls first open the same grant.
- Log structured outcomes and durations for `/mcp` authentication, `/introspect` and `/token`. Logs still omit tokens, codes and event bodies.
- Keep missing, invalid, expired, revoked and wrong-audience tokens on the existing 401 path. Keep scope checks, Firestore rules, kill switches and host checks unchanged.

## Persistent authentication change

- When the client's metadata lists `refresh_token`, `/authorize` adds `offline_access` to the consent request if ChatGPT omitted it.
- The consent page shows **Stay connected** and lets the member decline it without changing calendar or volunteer permissions.
- A refresh token is issued only if the approved grant includes `offline_access`.
- Existing connections created without a refresh token stay valid until the current access token expires. After this change is deployed, the member reconnects once so the new grant can receive a refresh token.

## Changes not retained from the earlier PR #66 branch

The earlier branch also contained overlapping cold-start work and unrelated startup changes. Those were removed while reconciling with `main`:

- duplicate introspection timeout, retry, 503 classification and malformed-response handling, which PR #65 already landed;
- role-split container entry modules and the matching Dockerfile/build change;
- extra diagnostic middleware;
- concurrent ChatGPT metadata fetch coalescing;
- longer member-role lookup timeouts and separate member-verification outage mapping.

Those items were not required for the refresh-token fix. Cloud Run remains min instances 0, max 2, request billing.

## Local validation

Recorded after reconciling this branch with `main`. GitHub Actions remains the authoritative full regression.

PR #65 validation already recorded on `main`:

- `npm run typecheck --prefix services/mcp`: passed
- `npm test --prefix services/mcp`: 106 passed, including introspection retry, timeout, false-challenge tests, and fail-closed validation of malformed HTTP 200 `/introspect` bodies
- Follow-up validation of malformed `/introspect` HTTP 200 bodies passed locally; a later `npm run test:mcp` on that workstation failed with a JavaScript heap out-of-memory error

Persistent-authentication update on this branch:

- `npm run lint`: passed
- `npm run typecheck --prefix services/mcp`: passed
- MCP unit tests, run one file at a time on this workstation: CIMD, OAuth, persistent authorization, auth HTTP, introspection validation, resource-server 401/503 handling, calendar search and volunteer helpers passed
- `tests/mcp-connected-apps.test.ts`: 5 passed, including declining **Stay connected** without dropping calendar or volunteer scopes
- `npm run check` could not load `@astrojs/check` on this workstation because WebAssembly memory allocation failed while virtual memory was nearly exhausted. GitHub Actions remains the authoritative check.
- `npm run test:mcp` was not completed locally for the same workstation memory limit. GitHub Actions remains the authoritative emulator run.

The emulator runs use `demo-1907-fyi` only. No production records are read or written.

## After PR #65 and PR #66 merged

[PR #65](https://github.com/hyperfocus/1907.fyi/pull/65) and [PR #66](https://github.com/hyperfocus/1907.fyi/pull/66) merged to `main` on 28 December 2026. The Hosting workflow for the PR #66 merge promoted the website, including the **Stay connected** consent markup. The Firebase MCP workflows for both merges finished successfully, but the Cloud Run deploy job was skipped. `MCP_DEPLOY_ENABLED` is unset, and neither merge dispatched **Firebase MCP**.

A later production check on 28 December 2026 found ChatGPT still calling the 27 December Cloud Run revisions.

| Item | Value |
| --- | --- |
| `main` after PR #66 | `eeeac1ffb5fff5f53989f310d665e6c5a685a987` |
| MCP commit still serving ChatGPT | `e9cde5ce5f49bb34037b8c8363edbd0094410c24` |
| Cloud Run `mcp` | revision `mcp-00006-rrj`, 100% traffic, created 2026-12-27 18:28 UTC |
| Cloud Run `mcp-auth` | revision `mcp-auth-00006-5pd`, 100% traffic, created 2026-12-27 18:27 UTC |
| Image | `us-central1-docker.pkg.dev/fyi-7fa4a/mcp/service:e9cde5ce5f49bb34037b8c8363edbd0094410c24` |
| `GET /health` | both services returned commit `e9cde5c` and those revision names |
| Firebase MCP after PR #65 | run `52339155824`, deploy job skipped, `deployed` empty |
| Firebase MCP after PR #66 | run `52347718635`, deploy job skipped, `deployed` empty |
| Hosting after PR #66 | production release succeeded; live consent HTML includes **Stay connected** |
| Scaling | still min instances 0, max 2 |

Hosting and Cloud Run were therefore on different commits. The website could show the new consent control. `mcp-auth` was still the 27 December authorization server.

### Latest connection

Cloud Run request logs, application startup logs and `mcp-auth` Firestore metadata were read again on 28 December 2026. Token hashes, authorization codes, PKCE values, state values and member identifiers were not copied into this note.

ChatGPT disconnected at 17:30:44 UTC (`POST /revoke`, HTTP 200, 6.436 s, `mcp-auth` cold start). It then started a new authorization:

| Time (UTC) | Event | Result |
| --- | --- | --- |
| 17:31:03 | `GET /authorize` | HTTP 302. Requested scope `volunteer.draft calendar.draft calendar.read volunteer.read`. `offline_access` omitted. |
| 17:31:08 | consent describe | HTTP 200 |
| 17:31:15 | consent decide | HTTP 200. New grant created. |
| 17:31:16 | `POST /token` | HTTP 200 in 0.364 s |
| 17:31:47 | first `POST /mcp` | HTTP 200 in 6.561 s after `mcp` cold start |
| 17:31:52 | `/introspect` | HTTP 200 in 0.357 s |
| 17:32:00 | three further `POST /mcp` calls | HTTP 200 in 0.222–0.339 s |

The grant stored `calendar.read`, `calendar.draft`, `volunteer.read` and `volunteer.draft`. It did not store `offline_access`. The matching token records contain one access token, expiring at 17:46:16 UTC, and no refresh token. The grant remained unrevoked during this check.

That authorization server issues a refresh token only when the grant includes `offline_access`. On `e9cde5c`, `/authorize` keeps the scopes ChatGPT requested. It does not add `offline_access` when ChatGPT omitted it. The live consent page shows **Stay connected** only when the described request includes `offline_access`. Because production `mcp-auth` did not add that scope, the new Hosting consent control could not put `offline_access` onto this grant.

No later `POST /token` reached `mcp-auth`. ChatGPT did not attempt a refresh exchange, which matches a connection that never received a refresh token. Refresh rotation, replay revocation and token-endpoint cold start therefore did not cause this grant to fail. The grant was not revoked for refresh-token reuse.

After 17:32:00 UTC, Cloud Run received no further `POST /mcp` calls in the sampled window. Later `GET /mcp` requests at 17:40, 17:55 and 18:28 UTC returned HTTP 401 without a matching `/introspect` call; those requests carried no usable bearer token. The reported later calendar failure, including a 17.8-second first attempt and a retry that stayed unresolved, did not arrive as a `POST /mcp` or `POST /token` on these services.

The earlier PR #65 defect is also still live on these revisions: introspection still uses a 5-second timeout, and a timeout is still classified by the 27 December resource server. That defect was not the cause of the 17:31 connection, which succeeded. It remains unfixed in production until Cloud Run is updated.

### Confirmed root cause

The remaining production authentication failure is that the merged PR #65 and PR #66 Cloud Run changes were not deployed. ChatGPT still authorized against `e9cde5c`. That server issued a 15-minute access token and no refresh token after ChatGPT again omitted `offline_access`. The Hosting release made the new consent page available, but it could not change the authorization server.

The previous fixes did not completely resolve production because a successful merge and a successful Hosting release do not update `mcp` or `mcp-auth`. The Firebase MCP report already distinguished a skipped deploy from `deployed=true`. This check adds a GitHub Actions warning when that skip happens, and it records that `GET /health` is the production confirmation.

No Cloud Run code change is required beyond deploying the already merged `main` commit. After that deploy, the existing connection still has no refresh token. A new reconnect is required so consent can offer **Stay connected** and the authorization server can issue a refresh token. Do not revoke the current grant, change scaling, or treat a Hosting release as the MCP update.

If a later production connection still fails after Cloud Run reports the merged commit, collect a new log trace before changing refresh, replay or token lifetime.

## Cost

The services stay on request billing with minimum instances at 0 and maximum instances at 2. This change does not add a paid service or always-on capacity.
