# Proposal: private 1907.fyi MCP service for ChatGPT (calendar)

**Status:** the architecture was approved for implementation, and the first increment (phases 1 and 2, publication option A) is implemented in `services/mcp`, `firestore.rules` and the website's `/account/connected-apps/` pages. Nothing is provisioned or deployed. Provisioning, the public endpoint and any deploy still need Scott's explicit approval under [AGENTS.md](../../AGENTS.md), because the Blaze approval covers only the notification stack in [NOTIFICATIONS.md](../NOTIFICATIONS.md). Operations, setup, cost and account requirements are in [MCP.md](../MCP.md).

## As implemented

The sections below are the original proposal. The implementation follows it, with these changes:

- **Two services, not one.** `mcp-auth` holds the OAuth server and token store in a separate Firestore database (`mcp-auth`), with deny-all rules and an IAM condition limiting its account to that database. `mcp` handles tool calls and has no Firestore role at all. The signer is a third account, `mcp-signer`, that only `mcp-runtime` can sign as. This is the "recommended tightening" taken further: no request handler holds both signing and token storage.
- **A synthetic principal instead of the member's own uid.** Custom tokens are minted for `mcp_<memberUid>` with an `mcp` claim (member, grant, scopes), not for the member's uid with `via: 'mcp'`. That uid has no profile, so no existing rule grants it anything. Only the new `mcp*` helpers do, and they check scope, the `mcpSettings/control` switches and the member's current role on every request. A leaked session therefore cannot act as the member on the website.
- **Drafts only.** `update_event` became `update_event_draft`: it refuses published, cancelled and archived events, enforced in the rules as well as the service. The `calendar.publish` scope, `publish_event` and option B are not implemented.
- **`request_publication` changes status.** It moves the draft to `needs-review` with a `request-publication` audit, so editors can see what is waiting, and returns the checklist and editor link.
- **Channel in the audit.** MCP audits carry `via: 'mcp'` and `previousAuditId`; the rules require both for MCP writes and forbid them for website writes. Optimistic concurrency uses `previousAuditId`.
- **Election filter in the rules.** In addition to the service check, the rules refuse MCP writes whose text matches the election patterns. The website editor guard remains a separate change.
- **Clients.** ChatGPT authenticates with its Client ID Metadata Document as a public client with PKCE. Dynamic client registration is not offered. Static redirect and client allowlists replace `registrationEnabled`.
- **Kill switches.** `mcpOps/control.enabled` (auth database) and `mcpSettings/control.enabled` / `.writesEnabled` (default database) replace the single control document; missing documents mean disabled. `revokeAllBefore` is not implemented. Disabling `mcpSettings/control` stops all access instantly.
- **Rate limits** are in memory per instance rather than in Firestore, bounded fleet-wide by `max-instances 2`.
- **Consent page path.** `/account/connected-apps/authorize/` (consent) and `/account/connected-apps/` (management) replace `/account/connect/`.

The decisions in the last section were settled as follows: option A only for now; access limited to `administrator` and `event-publisher`; refresh tokens expire after 30 days unused and grants after 90 days. Cloud Run approval remains open until Scott provisions it.

## Goal

Let an authorized lodge event manager work with the 1907.fyi calendar from ChatGPT:

1. Search the calendar.
2. Create a draft event.
3. Edit a draft or an existing event.
4. Publish an event, but only after explicit human approval.

The tools run as the signed-in member's own website identity and under the same Firestore rules as the website. They add no new privilege, no unrestricted Firestore access, and no route around the audit trail or the permanent election policy.

Out of scope for the first increment: deleting events (the rules refuse deletes anyway), announcements, volunteer opportunities, the skills registry, notifications, organization records, profiles, and any member personal information.

## What already exists and can be reused

| Concern | Existing implementation | Reuse |
| --- | --- | --- |
| Event validation | `calendarEventInputSchema`, `parseCalendarEventInput` and `toFirestorePayload` in `src/lib/events/validate.ts`. These enforce real dates, no invented times, recurrence rules, the member-reported restrictions, and the verified source for official events. | Reuse unchanged as the server-side schema. Tool input schemas are generated from it. |
| Authorization | `firestore.rules`: `isEventManager()` is `users/{uid}.role` in `administrator` or `event-publisher`. `groupSponsorAllowed` validates sponsors. Public reads are limited to `published` and `cancelled`. | Enforced by the rules themselves, because the service writes as the member (below). The service also pre-checks the role so it can give a clear refusal. |
| Atomic audit | `commitEventMutation` in `src/lib/firebase/calendar-events.ts`. It writes one batch: event, `calendarEventPrivate` and a new `calendarEventAudits` entry. The rules require the audit and private pointer to be created in the same batch (`matchingCreateAudit`, `matchingUpdateAudit`, `auditPairedWithEventMutation`). | Reuse. Refactor the module to take an injected `Firestore` instance and a mutation-allowed guard, instead of `getFirestoreDb()` and the browser-only `location` check in `write-env.ts`. |
| Publication workflow | Status moves through `draft → published / cancelled / archived` via `setCalendarEventStatus`, with an audit whose `afterStatus` must match. | Reuse. Publication is a status change through the same function. |
| Election safeguard | `looksLikeElectionContent` and `electionNotificationBlockReason` in `src/lib/notifications/election-filter.ts`, with `electionEditorialPolicy` in `src/lib/site.ts`. Today they guard notifications only. Calendar writes are not checked. | Apply to every MCP create, edit and publish, and refuse on a match. Recommend adding the same guard to the website event editor in a separate change. |
| Kill switch pattern | Notifications: `NOTIFICATIONS_KILL_SWITCH` env plus `notificationOps/control.killSwitch`, which clients cannot read or write. | Same pattern: `MCP_KILL_SWITCH` env plus `mcpOps/control`. |
| Cloud Run pattern | `services/notifications`: us-central1, request billing, least-privilege runtime service account, deploy via Workload Identity Federation, gated CI. | Same layout: `services/mcp`, its own service account, its own gated workflow. Never deploys from a pull request. |

## Architecture

```
ChatGPT (connector)
  │  MCP over Streamable HTTP + OAuth 2.1 bearer token
  ▼
Cloud Run "mcp" (us-central1)
  ├─ OAuth: /authorize, /token, /revoke, metadata endpoints
  ├─ MCP tools: search_calendar, create_event_draft, update_event,
  │             request_publication, publish_event
  ├─ Guards: kill switch → token → role → election filter → schema
  └─ Firebase client SDK signed in as the member (custom token)
         │  every read and write evaluated by firestore.rules
         ▼
     Firestore: calendarEvents / calendarEventPrivate / calendarEventAudits
     Firestore (Admin SDK, client-denied): mcpOps/control, mcpGrants, mcpRequests
```

### Acting as the member, not as a service

This is the central least-privilege decision.

- **The notification service uses the Admin SDK, and rules do not apply to it.** An MCP service built that way would hold project-wide Firestore access and would have to re-implement every rule correctly. That is the "unrestricted Firestore access" this proposal must avoid.
- **The MCP service instead uses the Admin SDK for exactly one privileged operation:** minting a short-lived Firebase custom token for the member's `uid`, with the claim `{ via: 'mcp' }`. It exchanges that for an ID token and uses the Firebase client SDK as that member.
- **All calendar reads and writes therefore go through `firestore.rules`.** A member without an event role is refused by the same rule that refuses them on the website. If an administrator removes the member's role, the next MCP call fails.
- **Runtime service account roles:**
  - `roles/iam.serviceAccountTokenCreator` on itself, to sign custom tokens.
  - `roles/datastore.user`, needed only for the client-denied `mcp*` collections.
  - **Recommended tightening:** separate the token signer from the `mcp*` store, so a request handler never holds both.
- **A `via: 'mcp'` claim in `request.auth.token` lets rules tell MCP writes apart.** The first rules change would use it to refuse direct `published` and `cancelled` writes that do not carry a valid approval (see Publication).

### Authentication (OAuth 2.1)

ChatGPT connectors authenticate to remote MCP servers with OAuth 2.1 using PKCE, discovered from protected-resource and authorization-server metadata. The exact metadata and client-registration requirements should be confirmed against current OpenAI and MCP documentation when implementation starts.

- **Authorization server.** The service is its own small authorization server, because Firebase Auth is not an OAuth provider for third parties.
  - `/authorize` redirects to a consent page at `/account/connect/` on 1907.fyi.
  - That page is excluded from the service worker, like the rest of `/account/`.
  - The member signs in with the existing Google sign-in. The page shows exactly what the connection can do, and the member approves.
  - The page posts the member's Firebase ID token to the service, which verifies it, then issues a one-time authorization code bound to the PKCE challenge, `client_id` and `redirect_uri`.
- **Clients.** Only registered redirect URIs on ChatGPT's documented callback origins are accepted. If dynamic client registration is required, registrations are accepted only for those origins and can be disabled from the control document.
- **Tokens.**
  - Access tokens are opaque, random and short-lived (15 to 60 minutes).
  - Refresh tokens rotate on every use and expire after 30 days of inactivity.
  - Both are stored only as SHA-256 hashes in `mcpGrants/{grantId}`, with `uid`, `clientId`, scopes, created and last-used times, and `revokedAt`.
  - Reuse of a rotated refresh token revokes the whole grant.
- **Scopes.** `calendar.read`, `calendar.draft` and `calendar.publish`. Consent can grant less than requested. The publish scope is never granted unless the member holds an event role at consent time, and that role is re-checked on every call.
- **No email, profile or contact data** is ever returned to ChatGPT. Tools return only event fields.

### Revocation

- **Member.** A "Connected apps" list at `/account/connect/` shows the member's grants and revokes any of them immediately.
- **Administrator.** An administrator can revoke any grant, or all MCP grants at once, through the control document.
- **Automatic.** Every call re-reads the grant and `users/{uid}.role`. A removed role, deleted account or revoked grant fails the next call. The rules enforce the role independently.
- **Standard endpoint.** `/revoke` (RFC 7009) is supported for the client.

### Duplicate prevention

1. **Idempotency.** Every write tool takes an `idempotencyKey`. The service records `mcpRequests/{sha256(uid + tool + key)}` with the request hash and result in the same transaction as the mutation, by deterministic id.
   - A retry with the same key returns the original result.
   - The same key with a different payload is refused.
2. **Deterministic create ids.** A draft's event id derives from the idempotency record. A retried batch cannot create a second event: the create audit's id must equal the event id and must not already exist (`newlyCreatedAudit`).
3. **Near-duplicate check.** Before creating, the service searches events on the same `startDate` (and any recurrence occurrences) for a normalized title match. On a hit it returns the existing event and requires `confirmDistinct: true` to proceed.
4. **Optimistic concurrency.** Edits and publication carry the `lastAuditId` the caller last saw. If another edit landed in between, the call is refused and the current version is returned.

### Explicit publication approval

Publication must never be a side effect of conversation. Two options are offered; the recommended one goes first.

**Option A: approval on 1907.fyi (recommended for the first increment).** `request_publication` validates the draft as if published (official-source and verification rules included) and runs the election filter. It returns a summary and a link to the existing website event editor. The member reviews and publishes there, through the existing UI and audit. This needs no rules change and no `calendar.publish` scope, so ChatGPT never publishes.

**Option B: in-chat approval (later increment).**
1. `request_publication` returns the exact rendered listing and a single-use approval code. The code is stored hashed, and bound to `uid`, `eventId`, `lastAuditId`, the payload hash and a 10-minute expiry.
2. `publish_event` requires that code. It is annotated as a consequential write, so ChatGPT asks the member to confirm. The service also requires the code, so it never relies on the client's confirmation alone.
3. Any edit after the request changes `lastAuditId` and voids the code.
4. A rules change refuses `published` and `cancelled` writes carrying `via: 'mcp'` unless a matching `mcpApprovals/{id}` is consumed in the same batch.

### Kill switch

Checked first on every request, before any token, Firestore or model-facing work:

- **`MCP_KILL_SWITCH`** environment variable. CI can set it to `true` and never clears it, matching the notification service.
- **`mcpOps/control`**, Admin-only and client-denied, with:
  - `killSwitch` to refuse everything;
  - `writesEnabled` to allow read-only operation;
  - `publishEnabled`;
  - `registrationEnabled`;
  - `revokeAllBefore`, a timestamp that invalidates all earlier grants.
- **Last resort.** Disable the Cloud Run service or remove its public invoker binding.

### Election safeguards (permanent)

- Every create, edit and publication runs `looksLikeElectionContent` over the title, description, location and cancellation notice.
  - On a match the call is refused with the `electionEditorialPolicy` text, and nothing is written.
  - Matches are not saved as drafts.
- Search results are filtered the same way, so the connector cannot surface election material even if it reached the calendar by another route.
- No tool creates announcements, notifications, social previews, nominations, candidate information or election schedules. Tool descriptions say so, but the server-side filter is the enforcement, not the description.
- The website event editor gains the same guard in a separate change, so the calendar stays consistent regardless of channel.

## Tools (first increment)

| Tool | Scope | Effect |
| --- | --- | --- |
| `search_calendar` | `calendar.read` | Published and cancelled occurrences in a date range, with an optional text filter, using `publicOccurrencesFromEvents`. Event managers can include their drafts. |
| `create_event_draft` | `calendar.draft` | Validates with `calendarEventInputSchema`, forcing `status: 'draft'` and `demonstration: false`. Election filter, idempotency, near-duplicate check, then an atomic event + private + audit batch. |
| `update_event` | `calendar.draft` | Partial edit merged onto the current record and fully re-validated. Requires the `lastAuditId` last seen. The status cannot change through this tool. |
| `request_publication` | `calendar.draft` | Publication pre-check. Returns the website review link (option A), or an approval code later (option B). |
| `publish_event` | `calendar.publish` | Option B only. Consumes the approval code. Not in the first increment. |

## Audit

- **Unchanged shape.** MCP writes use the existing `calendarEventAudits` entries (`byUid` is the member), so the website's history view shows them with no change.
- **Recommended rules and schema change.** Add an optional `via: 'mcp'` field to the audit, checked against `request.auth.token.via`, so history shows the channel.
- **Service log.** The service keeps its own structured log of tool calls (`uid`, tool, grant id, result, event id), never event bodies or tokens.

## Hosting and network

- **Public invoker.** ChatGPT calls from the public internet, so unlike the notification service this one needs a public invoker (`allUsers`), with authentication done by the bearer token. This is a material difference from the current posture and is called out for approval.
- **Mitigations:**
  - the kill switch first;
  - every route except metadata and OAuth requires a valid token;
  - per-grant and per-IP rate limits in Firestore;
  - small request-size limits;
  - `max-instances` capped low;
  - no secrets in responses.
- **Cost.** Request-based billing, scale to zero. The expected cost is negligible at lodge scale, but it is still a new paid surface needing approval.

## Phases

1. **Read-only pilot.** `search_calendar` only, with OAuth, revocation and the kill switch. Emulator tests and a rules unit test show no access beyond the member's own.
2. **Drafts.** `create_event_draft`, `update_event` and `request_publication` (option A). Idempotency, near-duplicate and concurrency tests. Election filter on the service and the website editor.
3. **In-chat publication (optional).** Option B, with the `mcpApprovals` rules change.

Each phase ships behind `writesEnabled` and `publishEnabled` set to off, and is enabled only by Scott after review.

## Decisions needed from Scott

- **Cloud Run:** approval for the `mcp` service with a public invoker, and the new `mcpOps`, `mcpGrants`, `mcpRequests` (and later `mcpApprovals`) collections.
- **Publication:** option A only, or a later option B.
- **Access:** whether volunteer organizers or group coordinators should ever get draft access. This proposal limits it to `administrator` and `event-publisher`, matching the rules.
- **Grant lifetime:** whether 30-day inactivity expiry suits members, or a shorter period is preferred.
