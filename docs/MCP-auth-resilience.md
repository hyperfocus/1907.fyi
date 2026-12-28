# MCP authentication resilience

This note records the production investigation of repeated ChatGPT sign-in prompts after [PR #63](https://github.com/hyperfocus/1907.fyi/pull/63) and [PR #64](https://github.com/hyperfocus/1907.fyi/pull/64). It does not change calendar or volunteer records. Production MCP was not redeployed for this investigation.

## What production was serving

| Item | Value |
| --- | --- |
| MCP commit | `e9cde5ce5f49bb34037b8c8363edbd0094410c24` |
| Cloud Run `mcp` | revision `mcp-00006-rrj`, 100% traffic |
| Cloud Run `mcp-auth` | revision `mcp-auth-00006-5pd`, 100% traffic |
| Scaling | min instances 0, max 2, concurrency 20, 1 CPU, 512 MiB, CPU throttling, startup CPU boost |
| Timeouts | `mcp` 60s, `mcp-auth` 30s |
| ChatGPT endpoint | `https://mcp-314903008502.us-central1.run.app/mcp` |

Unauthenticated `POST /mcp` returns 401 with `WWW-Authenticate` naming the resource metadata. `/health` reports the commit above.

## Observed member experience

ChatGPT asked the member to sign in several times. Some first requests took longer than a warm call. ChatGPT then reported that authentication was requested and accepted, a retry succeeded, and later calls completed in under a second. Published calendar search, recurring-event expansion, authorized drafts and volunteer reads all worked after a successful connection.

Logged HTTP durations did not show a single `/mcp` request lasting 30 seconds. Cold first requests were about 4 to 7 seconds. Warm `POST /mcp` 200 responses over the sampled window had a median of 0.777 seconds.

## Evidence

Cloud Run request logs, application logs and `mcp-auth` Firestore metadata were read on 2026-12-28. Token hashes, member identifiers and request bodies were not copied into this note.

### Refresh tokens stopped after ChatGPT omitted `offline_access`

On 2026-12-25 ChatGPT requested `calendar.read calendar.draft offline_access`. Those grants received refresh tokens. Hourly `POST /token` calls then succeeded, including cold starts of about 4 to 7 seconds, until the member disconnected on 2026-12-26.

From 2026-12-27 onward every `/authorize` request omitted `offline_access`. Examples:

- 2026-12-27: `calendar.draft calendar.read`
- 2026-12-28 13:12 UTC: `calendar.read volunteer.draft calendar.draft volunteer.read`

The authorization server issues a refresh token only when the grant includes `offline_access`. Grants created on 2026-12-27 and 2026-12-28 stored only access tokens. Access tokens last 15 minutes. After that, introspection correctly reports the token inactive and the resource server returns 401, so ChatGPT starts a new sign-in. Later 401s on 2026-12-28 at 14:34 UTC arrived more than 15 minutes after the 13:14 UTC token issue, with `/introspect` itself returning 200.

The server code that requires `offline_access` before issuing a refresh token did not change between those deployments. ChatGPT's published client metadata still lists the `refresh_token` grant. The authorization server already advertised `offline_access`. The client simply stopped requesting that scope.

### A cold-start introspection timeout was returned as an authentication failure

On 2026-12-27 at 16:26:41 UTC, three concurrent `POST /mcp` requests arrived after a valid token had been issued. Two `mcp` instances started, then `mcp-auth` started. `/introspect` took 5.262 seconds. The resource server's introspection timeout was 5 seconds. Application logs recorded `token verification failed The operation was aborted due to timeout`. The three MCP requests returned 401 after 8.878s, 9.864s and 5.007s. The member authorized again at 16:27:20 UTC. That earlier grant had not been used before it was replaced, so a new sign-in was not required to prove the token was invalid.

The same classification applied to any introspection exception: the resource server converted it into a 401 `invalid_token` challenge.

### Cold starts are real, and they are not the whole cause

Both services scale to zero. First requests after idle commonly take several seconds while the container starts and Firebase or Google clients initialize. Tokens themselves are stored as hashes in the `mcp-auth` database, so a restart does not erase a still-valid grant. After a warm-up, later calls on the same instance complete in a few hundred milliseconds.

Raising minimum instances would hide some cold-start delay and add always-on cost. The measured failures were expired access tokens without refresh, and a 5-second introspection timeout classified as 401. Those can be fixed without changing scale-to-zero.

## Remediation

The change keeps the existing authorization boundaries: bearer tokens, per-request introspection, role checks, Firestore rules, kill switches and consent.

- When ChatGPT's client metadata lists `refresh_token`, the consent request offers `offline_access` even if ChatGPT omitted it. The member sees **Stay connected** and can decline it. A refresh token is issued only if that permission is approved.
- Protected-resource metadata lists calendar and volunteer scopes only. `offline_access` remains on the authorization-server metadata.
- Transient verification failures return 503 with `Retry-After` and no authentication challenge. Invalid, expired and revoked tokens still return 401.
- Introspection waits up to 15 seconds per attempt and 25 seconds in total, with one retry for a transient failure. Google identity-token clients and ChatGPT metadata fetches are shared across concurrent first requests.
- Each Cloud Run role loads only its own entry module. Diagnostic logs record classified outcomes without tokens, query strings or member identifiers.

Existing connections created without `offline_access` stay valid until their current access token expires. After this change is deployed, the member reconnects once so the new grant can receive a refresh token.

## Local checks

`npm run typecheck --prefix services/mcp` and `npm test --prefix services/mcp` passed: 12 files, 106 tests, including recurring-event search, volunteer helpers, refresh persistence, concurrent initialization, expired and revoked tokens, and 503 handling for verification outages.

A local process start of the built service reached `/health` in about 1.2 seconds for `mcp-auth` and 1.0 seconds for `mcp`. The previous single-bundle build on this workstation reached `/health` in about 1.4 seconds. That measurement is Node startup only. Production cold starts remain several seconds because Cloud Run still has to create the instance.

`npm run test:mcp` could not start the Firestore emulator on this workstation: Java failed with `The paging file is too small for this operation to complete`. GitHub Actions remains the authoritative emulator run.

## Cost

The services stay on request billing with minimum instances at 0 and maximum instances at 2. This change does not add a paid service or always-on capacity. Expected MCP cost remains under the estimate in [MCP.md](MCP.md).
