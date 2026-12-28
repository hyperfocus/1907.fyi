# ChatGPT connector (MCP)

`services/mcp` lets authorized website members work with the 1907.fyi calendar and volunteer opportunities from ChatGPT: search, prepare drafts, edit drafts and ask for review. Publication, registration, cancellation and deletion stay on the website. An editor reviews calendar drafts in `/admin/calendar/`. A volunteer organizer reviews volunteer drafts in `/admin/volunteers/`.

**Status:** provisioned on project `fyi-7fa4a`. ChatGPT calls `https://mcp-314903008502.us-central1.run.app/mcp`. Hosting releases do not update that Cloud Run service. A push to `main` deploys MCP only when `MCP_DEPLOY_ENABLED` is `true`; otherwise dispatch **Firebase MCP** on `main`. Confirm a production update from the deploy job's `deployed=true` output and from `GET /health` on both Cloud Run services, not from a successful job result or a Hosting release. `GET /health` returns `{ ok, commit, revision }` with no secrets. Cloud Run does not forward `/healthz` to the container. Setup still needs Scott's explicit approval for any new project, DNS or IAM change. The design is in [proposals/chatgpt-mcp-calendar.md](proposals/chatgpt-mcp-calendar.md). Search, authorization and the skipped production deploy after PR #63 are in [MCP-calendar-security.md](MCP-calendar-security.md) and [MCP-production-recurrence.md](MCP-production-recurrence.md). Repeated ChatGPT sign-in prompts after a successful connection are covered in [MCP-auth-reliability.md](MCP-auth-reliability.md).

## What the connector can and cannot do

| Tool | Scope | Effect |
| --- | --- | --- |
| `search_calendar` | `calendar.read` | Lists published and cancelled events that have an actual occurrence in the inclusive date range (at most 400 days), with optional text and category filters. Recurring series with no occurrence in that range are omitted, and `count` is taken after that filter. With `includeDrafts` (which needs the draft scope) it also lists drafts, each with the `version` needed to edit it. |
| `create_event_draft` | `calendar.draft` | Creates a private draft from the dates and times the member supplied. Requires an `idempotencyKey`. Refuses near-duplicates unless `confirmDistinct` is true. |
| `update_event_draft` | `calendar.draft` | Changes a draft. Requires the `expectedVersion` last seen and an `idempotencyKey`. Refuses published, cancelled and archived events. |
| `request_publication` | `calendar.draft` | Marks a draft as needing review, runs the publication checklist and returns the editor link. Does not publish. |
| `search_volunteer_opportunities` | `volunteer.read` | Lists open, filled, cancelled and completed opportunities in a date range (at most 400 days). With `includeDrafts` (which needs `volunteer.draft`) it also lists drafts, each with the `version` needed to edit it. Never returns rosters, contact details, attendance or hours. |
| `create_volunteer_draft` | `volunteer.draft` | Creates a private volunteer draft. Requires an `idempotencyKey`, a stated date, a stated volunteer capacity, and lodge or community service. Refuses near-duplicates unless `confirmDistinct` is true. |
| `update_volunteer_draft` | `volunteer.draft` | Changes a volunteer draft. Requires `expectedVersion` and an `idempotencyKey`. Refuses published, cancelled, completed and archived opportunities. |
| `request_volunteer_review` | `volunteer.draft` | Marks a volunteer draft as needing review, returns the organizer link and checklist. Does not publish, register volunteers, or release a restricted source. |

Draft create, update and publication-review responses include `https://1907.fyi/admin/calendar/?edit=<eventId>`. Search returns that review link only for drafts, and only when the connection has `calendar.draft`. Published and cancelled search hits omit it. Volunteer results include `https://1907.fyi/admin/volunteers/?edit=<opportunityId>`.

The connector never infers dates, times or volunteer capacities. A missing start date, volunteer count or service scope is an input error, and the server instructions tell ChatGPT to ask rather than guess. It cannot publish, register or cancel volunteers, change a published opportunity, or create a separate calendar event for a volunteer opportunity. Published volunteer opportunities already appear on the calendar. It cannot read member records, rosters, skills profiles, contact information, attendance, individual hours, announcements, or anything outside the scopes granted. It never receives a member's Google or Firebase credentials.

Calendar access and volunteer access are independent. An event publisher can receive `calendar.read` and `calendar.draft` only. A volunteer organizer can receive `volunteer.read` and `volunteer.draft` only. An administrator can receive both. A request with no recognized scope still defaults to the calendar scopes, so an existing calendar connection does not gain volunteer access until the member reconnects and approves the volunteer scopes.

Volunteer drafts keep lodge service and community service separate. A named committee or group sponsor is stored only when the source names a listed group. Tasks, skills, named roles and participation details are saved only as stated. A public announcement uses `sourceUrl`. A member-reported or offline description is stored privately as `sourceNote`. A restricted Facebook group link is stored privately as `restrictedSourceUrl` and cannot be placed in the public `sourceUrl`. ChatGPT cannot set `sourceReleaseConfirmed`. The opportunity cannot leave draft until a volunteer organizer confirms that source in `/admin/volunteers/`.

Drafts record where the information came from. An `online` source uses `sourceUrl`. An `offline` source, such as a notice posted in the lodge, leaves `sourceUrl` empty and describes the source in `sourceAttribution`. The tool descriptions tell ChatGPT never to make up a link. Verification stays with website editors: `firestore.rules` refuses any MCP write that marks an event verified, sets a `verifiedDate`, or adds or rewords a `direct-confirmation` source. A draft can carry an editor's direct confirmation forward unchanged, and the service refuses to reword it. Each audit summary notes verification changes and their source. The publication checklist tells the member that an editor marks the event verified in the website editor, where the verification date fills in with today's date in America/New_York and can be set earlier.

The permanent election editorial policy applies on three layers: the service refuses election material with the `electionEditorialPolicy` text before writing, `firestore.rules` refuses MCP calendar writes whose title, description, location, source attribution or cancellation notice match the same patterns, and MCP volunteer writes whose title, description, location, skills, details, roles, contact label, cancellation notice or private source notes match those patterns, and search results drop election material.

## Architecture

Two Cloud Run services run the same image (`MCP_ROLE` selects the role), so the OAuth signing and token store never share an identity with the code that handles tool calls.

```
ChatGPT ──OAuth 2.1 + PKCE──▶ mcp-auth (mcp-auth-runtime)
   │                            ├─ /.well-known/oauth-authorization-server, /authorize, /token, /revoke
   │                            ├─ /introspect   (only mcp-runtime, Google OIDC)
   │                            ├─ /api/*        (1907.fyi consent and connected-apps pages, CORS for 1907.fyi only)
   │                            └─ Firestore database "mcp-auth" (deny-all rules; hashes only)
   │
   └─MCP Streamable HTTP + bearer──▶ mcp (mcp-runtime)
                                ├─ introspects every request at mcp-auth (no cache)
                                ├─ signs a custom token as mcp-signer (uid mcp_<memberUid>)
                                └─ Firebase client SDK ──▶ default Firestore, evaluated by firestore.rules
```

- **Issuer:** `https://mcp-auth-314903008502.us-central1.run.app`
- **MCP endpoint (resource):** `https://mcp-314903008502.us-central1.run.app/mcp`
- Both URLs are the deterministic Cloud Run addresses for project number `314903008502`, so they are known before the first deploy. A custom domain is optional and would change `MCP_ISSUER`, `MCP_RESOURCE`, the CSP and `PUBLIC_MCP_AUTH_URL` together.

### Sign-in and consent

1. ChatGPT reads the protected-resource metadata from the MCP endpoint, then the authorization-server metadata.
2. ChatGPT identifies itself with its Client ID Metadata Document, `https://chatgpt.com/oauth/client.json`. The authorization server fetches only allowlisted client ids (redirects refused, 5-second timeout, 64 KB cap), accepts the document only if it lists public-client token exchange (`none`), and keeps only allowlisted redirect URIs (`https://chatgpt.com/connector_platform_oauth_redirect`).
3. `/authorize` stores a 10-minute request and sends the browser to `https://1907.fyi/account/connected-apps/authorize/#request=…`. The request id is in the fragment, so it never reaches server logs.
4. The member signs in with Google on 1907.fyi. The page sends the member's Firebase ID token to `mcp-auth`, which verifies it, reads the member's role from `users/{uid}` with that same token, and shows who is asking and what each scope allows. Administrators, event publishers and volunteer organizers can approve the scopes their role can use. Approval needs a sign-in from the last 24 hours. The member can narrow the request to read-only. If the client metadata lists the `refresh_token` grant, consent also offers **Stay connected** even when ChatGPT omitted `offline_access`. The member can uncheck that option and approve a 15-minute connection only.
5. `mcp-auth` issues a one-time code bound to the PKCE S256 challenge, client and redirect URI, and ChatGPT exchanges it for tokens.

### Tokens and revocation

- Access and refresh tokens are opaque random strings. Only SHA-256 hashes are stored.
- Access tokens last 15 minutes. A refresh token is issued only when the member approved **Stay connected** (`offline_access`). Refresh tokens rotate on every use and expire after 30 days unused. A grant ends after 90 days regardless. Offering `offline_access` does not add calendar or volunteer permissions.
- Reusing an authorization code or a rotated refresh token revokes the whole grant (replay protection).
- A new approval from the same member for the same client revokes the earlier grant.
- Members see and disconnect their connections at `/account/connected-apps/`. Administrators can list and disconnect anyone's. ChatGPT can also call `/revoke` (RFC 7009).
- The MCP service introspects every request with no cache, so a disconnect takes effect on the next call.
- A missing, unknown, expired or revoked token is still HTTP 401 with a `WWW-Authenticate` challenge. If `mcp-auth` cannot be reached, times out, returns an HTTP error, or returns a malformed HTTP 200 body, `/mcp` returns HTTP 503 `temporarily_unavailable` and does not ask ChatGPT to sign in again. Introspection waits up to 15 seconds and retries once, which covers a measured Cloud Run cold start without raising `min-instances`.

### Acting as the member

The MCP service never uses the Admin SDK for calendar or volunteer data. For each connection it signs a short-lived Firebase custom token for the synthetic uid `mcp_<memberUid>` with the claim `mcp: { uid, grant, scopes }`, signs in with the Firebase client SDK, and reads and writes as that principal. `firestore.rules` gives that principal nothing except through the `mcp*` helpers, and those require:

- the scope for the operation;
- `mcpSettings/control.enabled` (and `writesEnabled` for drafts) in the default database;
- that `users/{memberUid}.role` still matches the permission: `administrator` or `event-publisher` for calendar scopes, and `administrator` or `volunteer-organizer` for volunteer scopes, checked on every read and write;
- for writes, `status == 'draft'` before and after, and election-free text on calendar and volunteer writes.

A read-only calendar connection (`calendar.read` alone) can read only published and cancelled events. A read-only volunteer connection (`volunteer.read` alone) can read only open, filled, cancelled and completed opportunities. Drafts need the matching draft scope. A volunteer draft connection can get a private opportunity record for versioning, but it cannot list private records or read volunteer audits. Registration audits contain member identifiers and stay organizer-only, matching calendar audits. Volunteer rules refuse MCP verification, a non-null `verifiedDate`, election material, a public Facebook `sourceUrl`, a non-Facebook `restrictedSourceUrl`, and any write that sets `sourceReleaseConfirmed`. Those checks run on the `mcpRequests` record so organizer saves stay within the expression budget.

The principal is isolated from ordinary member permissions. `signedIn()` and `isSelf()` in `firestore.rules` exclude any token with an `mcp` claim and any `mcp_…` uid, so the principal has no profile, personal subcollections, role inheritance or organization grants, even if a document is created at its uid. A calendar-only connection cannot use the public volunteer reads other visitors get. A volunteer connection cannot read registrations, attendance, skills profiles or discovery records. `storage.rules` gives the principal no Storage access, including public portraits. Emulator tests in `tests/rules/mcp-calendar.test.ts`, `tests/rules/mcp-volunteer.test.ts` and `tests/rules/leadership-directory.test.ts` check each denial alongside an ordinary account that is allowed.

So a removed role, a disabled switch or a revoked scope fails the next call in the rules themselves, not only in service code. These synthetic `mcp_…` users appear in Firebase Authentication after first use. They have no profile, no password and no provider other than custom tokens, and deleting one is harmless (it is recreated on the next call).

## Reliability and atomicity

- **What is atomic.** Each draft change commits one Firestore batch under the rules: the record, its private companion, the audit entry (with `via: 'mcp'` and `previousAuditId`) and the `mcpRequests` idempotency record. Calendar creates use the event id; volunteer creates use the opportunity id (`mcpv-…`). Edits use the new audit id. Either all of the writes land or none do. A volunteer mutation must create that request record in the same batch, and the record must match the operation type, opportunity id, member and grant. An existing record, including a calendar record with the same id, cannot be reused. A calendar request created in the same batch cannot authorize a volunteer mutation, and a volunteer request cannot authorize a calendar mutation, even when the connection has both sets of permissions. The audit `afterStatus` must match the opportunity status after the batch. History in `/admin/calendar/` and `/admin/volunteers/` shows MCP changes with the channel.
- **What is not atomic.** The OAuth database (`mcp-auth`) and the calendar are separate databases written by separate identities. Token issuance, introspection, `lastUsedAt` updates and revocation are not in the same transaction as calendar writes. A revocation that lands while a write is in flight can let that one write finish. The next call fails.
- **Transient verification failures.** `/mcp` asks `mcp-auth` `/introspect` on every call. RFC 7662 reports an unknown or expired token as HTTP 200 with `active: false`, which remains a 401 challenge. A timeout, network error, non-success HTTP status, invalid JSON, or HTTP 200 body that is missing required fields is a temporary outage, not a verdict on the member's token.
- **Idempotency.** A create's event id is derived from the member and the `idempotencyKey`. A retry with the same key and the same draft returns the original event; the same key with a different draft is refused; the rules refuse a second create of the same id. An edit's audit id is derived from the member, event and key, and the edit's `mcpRequests/{auditId}` record stores a hash of the action, event, expected version and requested change. The rules refuse any MCP edit without that record and never let it be rewritten. A retry with the same key and the same change returns the applied result (`replayed: true`); the same key with a different change, or used for `request_publication` after an edit, is refused as a conflict. Of several concurrent calls sharing a key, exactly one is applied.
- **Concurrency.** An edit must name the version (the last audit id) it was based on, and the rules check that the new audit follows it. If someone else changed the draft first, the call is refused with the current version.
- **Duplicates.** Before creating, the service compares events on the same date or occurrence by title-word overlap and returns possible matches. The member must confirm with `confirmDistinct` to proceed.

## Security controls

- **Kill switches, checked before any other work:**
  - `MCP_KILL_SWITCH=true` (environment, both services). CI deploys `true` unless the repository variable is exactly `false`.
  - `mcpOps/control.enabled` in the `mcp-auth` database. Missing means disabled. Cached for 15 seconds.
  - `mcpSettings/control.enabled` and `.writesEnabled` in the default database. Missing means disabled. Read by the rules on every request.
  - `MCP_WRITES_ENABLED` defaults to `false`.
- **Rate limits** (per instance, in memory): 60 requests a minute per IP on the auth service (30 on token and revoke); 120 per IP and 60 per connection on the MCP service. With `max-instances 2` the fleet-wide ceiling is twice those figures.
- **Request hygiene:** strict `Host` checks (421 otherwise), `Origin` allowlists, 8 KB bodies on the auth API, `no-store` and `nosniff` headers, and no tokens or event bodies in logs.
- **Website:** the consent and connected-apps pages live under `/account/`, are `noindex`, are excluded from the service worker and are served `no-store`. They follow only `https://chatgpt.com` redirects. The Hosting CSP lists the issuer in `connect-src`.

### IAM boundaries

| Account | Used by | Grants | Not granted |
| --- | --- | --- | --- |
| `mcp-auth-runtime@fyi-7fa4a.iam.gserviceaccount.com` | `mcp-auth` | `roles/datastore.user` on the project **with an IAM condition** limiting it to the `mcp-auth` database | Default database, token signing, Workload Identity |
| `mcp-runtime@fyi-7fa4a.iam.gserviceaccount.com` | `mcp` | `roles/iam.serviceAccountTokenCreator` on `mcp-signer` only | Any Firestore role (calendar access is the member's, under the rules) |
| `mcp-signer@fyi-7fa4a.iam.gserviceaccount.com` | signing identity only | None. It holds no roles and has no keys | Everything |
| `mcp-deploy@fyi-7fa4a.iam.gserviceaccount.com` | GitHub Actions via WIF | `roles/run.developer` (project), `roles/artifactregistry.writer` on the `mcp` repository, `roles/iam.serviceAccountUser` on the two runtime accounts | `run.admin`, IAM changes, Firestore, the signer |

Firebase custom tokens are signed through `iamcredentials.signBlob` as `mcp-signer`. The token's issuer is `mcp-signer`, and Firebase Authentication accepts custom tokens signed by any service account in the project. That is the one privileged operation, and only `mcp-runtime` can perform it.

The CI deploy never changes who can invoke the services. Granting `allUsers` the invoker role is a one-time step in the setup below. If the organization enforces domain-restricted sharing (`iam.allowedPolicyMemberDomains`), that step needs a project-level policy exception first.

## Public HTTPS or Secure MCP Tunnel

**Recommendation: public HTTPS on Cloud Run.**

- OpenAI's Secure MCP Tunnel keeps an MCP server off the public internet by running a `tunnel-client` that connects outward to OpenAI. That client must run continuously. On Cloud Run that means `min-instances 1` with always-on CPU, roughly $40 to $60 a month instead of near zero, or a separate VM.
- The tunnel hides only the MCP endpoint. OAuth still needs the member's browser to reach `/authorize`, and ChatGPT to reach `/token`, so `mcp-auth` would be public either way.
- OpenAI's documentation says the tunnel and development tunnels do not replace the public HTTPS endpoint required to submit a plugin. That does not matter for private use, but it is another reason not to build on it.
- The protections that matter (bearer tokens introspected on every call, the rules, kill switches and rate limits) are the same either way.

Revisit the tunnel if the lodge ever wants the connector usable only from one ChatGPT workspace at the network level.

## ChatGPT account requirements

- A ChatGPT **Business, Enterprise or Edu** workspace. These are paid OpenAI plans, outside this project's billing. This setup uses a workspace plugin so access can be managed in one place; confirm current plan availability with OpenAI before subscribing.
- **ChatGPT on the web.** The plugin is created there.
- The person creating the plugin must be a workspace owner or admin, or have the workspace permission to create plugins with MCPs. Workspace security settings (including Lockdown) can block custom MCP servers.
- Each lodge member who uses it needs a 1907.fyi website account with the `administrator`, `event-publisher` or `volunteer-organizer` role, and access to the workspace plugin.
- ChatGPT treats tools without `readOnlyHint` as write actions and asks the member to confirm them. `search_calendar` and `search_volunteer_opportunities` are read-only. The draft tools ask for confirmation.

## Cost estimate

At lodge scale (a few members, tens of tool calls a week) the monthly cost is expected to be **under $1**, most likely $0:

| Item | Assumption | Expected cost |
| --- | --- | --- |
| Cloud Run, two services | Request billing, scale to zero, max 2 instances, under 10,000 requests a month | $0. Within the monthly free tier (2 million requests, 180,000 vCPU-seconds, 360,000 GiB-seconds per billing account) |
| Firestore `mcp-auth` database | A few thousand small reads and writes a month, under 1 MB stored | Pennies. The free quota applies only to the `(default)` database, so this database is billed from the first operation at standard rates (cents per 100,000 operations) |
| Default Firestore database | MCP rule checks (`get()` of the control and profile documents) and calendar writes | Negligible; inside the existing free quota at this volume |
| Artifact Registry `mcp` | 5 images kept, about 150 MB each | About $0.05 to $0.10 a month above the 0.5 GB free allowance |
| Firebase Authentication | A handful of synthetic `mcp_…` users signing in with custom tokens | $0 at this volume |
| Egress, logging | Small JSON responses; default log retention | $0 within free allowances |

The ChatGPT Business, Enterprise or Edu subscription is the significant cost and is outside Google Cloud. Set a budget alert on the billing account (for example $5 a month) when the services are provisioned.

## Setup (Scott only)

Automated contributors do not run any of these commands. Each step needs Scott's approval and an authenticated `gcloud` and `firebase` session as a project owner. Use `us-central1` and project `fyi-7fa4a` (number `314903008502`) throughout.

### 1. APIs

```powershell
gcloud services enable run.googleapis.com artifactregistry.googleapis.com iamcredentials.googleapis.com `
  firestore.googleapis.com identitytoolkit.googleapis.com sts.googleapis.com --project fyi-7fa4a
```

### 2. Service accounts and IAM

```powershell
$P = 'fyi-7fa4a'; $D = "$P.iam.gserviceaccount.com"
foreach ($a in 'mcp-auth-runtime','mcp-runtime','mcp-signer','mcp-deploy') {
  gcloud iam service-accounts create $a --project $P --display-name "1907.fyi MCP $a"
}

# mcp-auth-runtime: Firestore only in the mcp-auth database.
gcloud projects add-iam-policy-binding $P --member "serviceAccount:mcp-auth-runtime@$D" --role roles/datastore.user `
  --condition "expression=resource.name=='projects/$P/databases/mcp-auth',title=mcp-auth-database-only"

# mcp-runtime: may sign as mcp-signer, nothing else.
gcloud iam service-accounts add-iam-policy-binding "mcp-signer@$D" --project $P `
  --member "serviceAccount:mcp-runtime@$D" --role roles/iam.serviceAccountTokenCreator

# mcp-deploy: deploy only.
gcloud projects add-iam-policy-binding $P --member "serviceAccount:mcp-deploy@$D" --role roles/run.developer --condition None
foreach ($a in 'mcp-auth-runtime','mcp-runtime') {
  gcloud iam service-accounts add-iam-policy-binding "$a@$D" --project $P --member "serviceAccount:mcp-deploy@$D" --role roles/iam.serviceAccountUser
}
```

Verify the boundary afterwards: `gcloud projects get-iam-policy fyi-7fa4a --flatten bindings --filter "bindings.members:mcp-"` should show only the two project bindings above, and `mcp-runtime` must have no `datastore` role.

### 3. The `mcp-auth` database

```powershell
gcloud firestore databases create --database mcp-auth --location nam5 --type firestore-native --project fyi-7fa4a
firebase deploy --only firestore --config services/mcp/firebase.mcp-auth.json --project fyi-7fa4a
foreach ($c in 'mcpAuthRequests','mcpAuthCodes','mcpGrants','mcpTokens') {
  gcloud firestore fields ttls update expireAt --collection-group $c --enable-ttl --database mcp-auth --project fyi-7fa4a
}
```

The deployed rules for `mcp-auth` deny all client access. The TTL policy removes expired requests, codes, tokens and grants about seven days after they expire.

### 4. Artifact Registry

```powershell
gcloud artifacts repositories create mcp --repository-format docker --location us-central1 --project fyi-7fa4a
gcloud artifacts repositories add-iam-policy-binding mcp --location us-central1 --project fyi-7fa4a `
  --member "serviceAccount:mcp-deploy@fyi-7fa4a.iam.gserviceaccount.com" --role roles/artifactregistry.writer
```

Add a cleanup policy keeping the 5 most recent versions, in the same form as the notifications repository ([NOTIFICATIONS.md](NOTIFICATIONS.md#artifact-registry-cleanup)).

### 5. Workload Identity Federation

Use a separate pool so no other workflow can impersonate `mcp-deploy`:

```powershell
gcloud iam workload-identity-pools create github-actions-mcp --location global --project fyi-7fa4a
gcloud iam workload-identity-pools providers create-oidc github-mcp --location global --project fyi-7fa4a `
  --workload-identity-pool github-actions-mcp --issuer-uri https://token.actions.githubusercontent.com `
  --attribute-mapping "google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" `
  --attribute-condition "assertion.repository_id=='1499321256' && assertion.repository_owner_id=='969214' && assertion.workflow_ref.startsWith('hyperfocus/1907.fyi/.github/workflows/firebase-mcp.yml@') && ((assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))"
gcloud iam service-accounts add-iam-policy-binding mcp-deploy@fyi-7fa4a.iam.gserviceaccount.com --project fyi-7fa4a `
  --role roles/iam.workloadIdentityUser `
  --member "principalSet://iam.googleapis.com/projects/314903008502/locations/global/workloadIdentityPools/github-actions-mcp/attribute.repository_id/1499321256"
```

The condition matches the notification pool's: this workflow only, `main` only, never `pull_request`.

### 6. Server API key

Create a dedicated API key for the MCP service, restricted to the **Identity Toolkit API**, **Token Service API** and **Cloud Firestore API**, with no application restriction (server-to-Google calls send no referrer). Like the website's Firebase web key it identifies the project and is not a secret, but keeping it separate means tightening or rotating the website key cannot break the connector.

### 7. GitHub repository variables

| Variable | Value | Notes |
| --- | --- | --- |
| `GCP_MCP_WORKLOAD_IDENTITY_PROVIDER` | `projects/314903008502/locations/global/workloadIdentityPools/github-actions-mcp/providers/github-mcp` | |
| `MCP_DEPLOY_SERVICE_ACCOUNT` | `mcp-deploy@fyi-7fa4a.iam.gserviceaccount.com` | |
| `MCP_FIREBASE_API_KEY` | the key from step 6 | Variable, not secret |
| `MCP_PRODUCTION_DEPLOY` | `true` only when deploying | Absent or any other value blocks every deploy |
| `MCP_DEPLOY_ENABLED` | `true` only if pushes to `main` should deploy | `workflow_dispatch` does not read it |
| `MCP_KILL_SWITCH` | leave unset for the first deploy | Only the exact string `false` clears the environment kill switch |
| `MCP_WRITES_ENABLED` | leave unset until reads are verified | Only the exact string `true` enables drafts |
| `PUBLIC_MCP_AUTH_URL` | `https://mcp-auth-314903008502.us-central1.run.app` | Shows the website's connected-apps pages after the next Hosting release; recorded in release provenance |

### 8. First deploy (private)

Run **Firebase MCP** → **Run workflow** on `main` with `MCP_PRODUCTION_DEPLOY=true`. Both services deploy private, with the kill switch on and writes off. Confirm in the console that `mcp-auth` runs as `mcp-auth-runtime`, `mcp` runs as `mcp-runtime`, both use min 0 and max 2 instances, and both URLs match the ones above.

Check them privately with your own identity:

```powershell
$t = gcloud auth print-identity-token
curl.exe -H "Authorization: Bearer $t" https://mcp-auth-314903008502.us-central1.run.app/health
curl.exe -H "Authorization: Bearer $t" https://mcp-314903008502.us-central1.run.app/.well-known/oauth-protected-resource/mcp
```

### 9. Control documents

Create them in the console (clients cannot write either):

- `mcp-auth` database: `mcpOps/control` = `{ enabled: true }`
- default database: `mcpSettings/control` = `{ enabled: true, writesEnabled: false }`

Make sure the current `firestore.rules` (with the MCP helpers) is deployed to the default database through the existing Firestore rules workflow.

### 10. Go public

This is the step that exposes the endpoints. ChatGPT and members' browsers must reach them without Google credentials:

```powershell
foreach ($s in 'mcp-auth','mcp') {
  gcloud run services add-iam-policy-binding $s --region us-central1 --project fyi-7fa4a --member allUsers --role roles/run.invoker
}
```

Then set `MCP_KILL_SWITCH` to `false` and run the workflow again. Confirm that `https://mcp-auth-314903008502.us-central1.run.app/.well-known/oauth-authorization-server` returns metadata and that an unauthenticated `POST` to the MCP endpoint returns 401 with a `WWW-Authenticate` header naming the resource metadata.

### 11. Register in ChatGPT

In the ChatGPT Business, Enterprise or Edu workspace, on the web:

1. Open **Plugins**, select **+**, then **Add custom MCP server**.
2. Name: `1907.fyi calendar`. Description: "Search the 1907.fyi calendar and volunteer opportunities and prepare drafts for website review."
3. Connection: server URL `https://mcp-314903008502.us-central1.run.app/mcp`.
4. Authentication: **OAuth**, using Client ID Metadata Documents (no static client id or secret). Leave dynamic client registration off; the authorization server does not offer it.
5. Accept the risk notice and select **Create as a plugin**. Confirm the calendar and volunteer tools appear. Existing connections keep their granted scopes until the member reconnects and approves any newly requested volunteer scopes.
6. Install the plugin, start a conversation, type `@`, choose it, and complete sign-in on 1907.fyi.
7. Ask for a search, confirm the results, then disconnect from `/account/connected-apps/` and confirm the next call asks to reconnect.

After reads look right, set `writesEnabled: true` in `mcpSettings/control` and `MCP_WRITES_ENABLED=true`, deploy, and try one draft end to end, including the review link and the publication request.

### 12. Refresh the tools after a schema change

ChatGPT keeps a copy of each tool's input schema from when the plugin was created or last refreshed. When a release changes a tool schema, ChatGPT keeps offering the old choices until the plugin is refreshed. For example, the `other` category was added to `create_event_draft`, `update_event_draft` and the `search_calendar` category filter.

1. Deploy `firestore.rules` first (the Hosting release's Firestore step), then the MCP service. Deploying in that order means the rules never refuse a value the tools already offer.
2. In the ChatGPT workspace, open **Plugins**, open `1907.fyi calendar`, and refresh its tools. If no refresh option is shown, remove the plugin and add it again as in step 11. Workspace owners may need to approve the updated plugin before members see it.
3. Confirm with an MCP Inspector `tools/list` (see [Local development and validation](#local-development-and-validation)) or in ChatGPT that `category` lists `other`.

Members' existing grants keep working; they don't need to sign in again.

## Emergency stop

Any one of these stops the connector. Use them in this order:

1. **Instant, no deploy:** set `mcpSettings/control.enabled` to `false` in the default database. The rules refuse every MCP read and write on the next request.
2. Set `mcpOps/control.enabled` to `false` in the `mcp-auth` database. New sign-ins, token refreshes and introspection stop within 15 seconds.
3. Deploy with `MCP_KILL_SWITCH` unset (the workflow default is on), or set `MCP_KILL_SWITCH=true` on a new revision in the console.
4. Remove the `allUsers` invoker binding from both services.
5. Set `MCP_PRODUCTION_DEPLOY` to anything other than `true` so CI cannot roll a new revision over the stop.

To revoke one person's access, disconnect their grant at `/account/connected-apps/` (administrators can see everyone's) or change their website role. To revoke everyone's, disable the switches above. Grants are kept for review and expire through TTL.

## Local development and validation

```bash
npm ci --prefix services/mcp
npm run typecheck --prefix services/mcp
npm test --prefix services/mcp          # unit tests: OAuth, HTTP, tools, rate limits, CIMD
npm run test:mcp                        # end-to-end against the Auth and Firestore emulators and firestore.rules
```

For MCP Inspector, start the emulators (`npm run emulators`), then build and run the local harness. It refuses to start outside the emulators or a `demo-` project, seeds a test publisher, completes OAuth and prints a bearer token:

```bash
npm run build --prefix services/mcp && npm run local --prefix services/mcp
npx @modelcontextprotocol/inspector@latest --cli http://localhost:8788/mcp --transport http \
  --header "Authorization: Bearer <token>" --method tools/list
```

CI runs the unit tests and a container build (without pushing) in `verify.yml`, and the emulator end-to-end tests in the MCP emulator job, in parallel with the rules tests. The deploy workflow `firebase-mcp.yml` has no pull request trigger.

## Extending the connector

New capabilities belong in new tools with their own scopes. Volunteer management uses `volunteer.read` and `volunteer.draft`, enforced by `mcpVolunteerReader` and `mcpVolunteerDrafter`, and stays independent of calendar scopes. Further capabilities should follow the same pattern. Add scopes to `SCOPES` in `services/mcp/src/config.ts` and to `scopeLabels` in `src/lib/mcp/connected-apps.ts` before implementing.
