# MCP production recurrence verification

This note records the production check after [PR #63](https://github.com/hyperfocus/1907.fyi/pull/63) merged. It does not change calendar records.

## What production was serving

| Item | Value |
| --- | --- |
| Merged remediation | PR #63, merge commit `a5e2571dcfe2b32f21307ddd4dc906898d049f1b`, fix commit `9f28472e7c673be3e772e463df4f34aa0692036c` |
| Website Hosting | Firebase Hosting run `52144833718` promoted `a5e2571` |
| MCP workflow after the merge | Firebase MCP run `52144833705` tested `a5e2571`; the deploy job was skipped |
| Last MCP deploy | workflow_dispatch run `51933338974` of `3c7faeb65a44ee94fbfc5919cf5ab101cb133252` on 2026-12-26 |
| Cloud Run `mcp` | revision `mcp-00005-bx6`, 100% traffic, image tag `3c7faeb65a44ee94fbfc5919cf5ab101cb133252` |
| Cloud Run `mcp-auth` | revision `mcp-auth-00005-rhl`, 100% traffic, same image tag |
| ChatGPT endpoint | `https://mcp-314903008502.us-central1.run.app/mcp` |

`9f28472` is not an ancestor of `3c7faeb`. The deployed `searchCalendar` still keeps a series when `startDate <= to && eventSpanEnd >= from`, then fills `occurrences` from expanded dates. `count` is that unfiltered list. `main` already filters with `eventOccursInRange` and counts after that filter.

## Why the merge did not update MCP

Hosting and MCP are separate workflows. The PR #63 merge published the website and Firestore rules. Firebase MCP ran because `services/mcp/**` changed, but the deploy job requires `MCP_DEPLOY_ENABLED=true` on a push. That variable is unset. `workflow_dispatch` does not read it. The last successful Cloud Run deploy was a manual dispatch of the volunteer-opportunities merge, not the search fix.

A green Hosting run is not evidence that ChatGPT is calling the new MCP image.

## Live February 2027 results

Independent ChatGPT plugin testing after the merge still saw the old defect:

| Search date | Expected records | Actual records |
| --- | --- | --- |
| 2 February 2027 | 1 | 2 |
| 3 February 2027 | 0 | 2 |
| 16 February 2027 | 1 | 2 |
| 26 February 2027 | 1 | 3 |

The extra membership-meeting rows had empty `occurrences` arrays. 26 February includes a music-event draft when `includeDrafts` is enabled.

Published production calendar records on the check date included the first-Tuesday and third-Tuesday General Membership Meeting series (`2027-01-05` / `2027-01-19`, weekday 2, through `2027-12-31`) and a one-time 4 February 2027 benefit. Those published records do not change the expected membership-meeting counts for 2, 3, 16 or 26 February. Unauthenticated `POST /mcp` returns 401. This workstation did not mint a production ChatGPT token.

The live plugin counts match the undeployed span-overlap search, not the code on `main`.

## Follow-up in this change

- Keep the search fix on `main`. Recurrence tests now also call `search_calendar` and the emulator MCP handler, including a 26 February draft that appears only when `includeDrafts` is authorized.
- Expose `GET /health` with `ok`, optional commit SHA from `MCP_BUILD_SHA`, and Cloud Run `K_REVISION`. The deploy workflow sets `MCP_BUILD_SHA` to the git commit.
- Record in the Firebase MCP workflow whether production Cloud Run was actually updated. The report uses the deploy job's `deployed=true` output, which is written only after both Cloud Run services finish. A superseded release that skips inside the deploy lock is reported as skipped, even if the deploy job succeeded.

## Remaining production step

Dispatch **Firebase MCP** on current `main` so Cloud Run runs the search fix. Then confirm `GET /health` shows that commit and that the February searches match the expected counts. Until that deploy, production still serves `3c7faeb`. Passing local tests, merging this follow-up, or publishing the website is not that confirmation.

## Local validation

- `npm run typecheck --prefix services/mcp`: passed
- `npm test --prefix services/mcp`: 85 passed, including `search_calendar` handler tests and `/health` diagnostics
- `npm test`: 917 passed
- `npm run lint`: passed
- `npm run check`: 0 errors
- `npm run test:mcp`: 25 passed, including the February membership-meeting searches and the 26 February draft through the MCP request handler
- `tests/rules/mcp-calendar.test.ts` and `tests/rules/mcp-volunteer.test.ts`: 29 passed

The full `npm run test:rules` suite crashed the local Firestore emulator after an out-of-memory error. That is a workstation limit, not an assertion failure in the MCP calendar rules. GitHub Actions remains the authoritative full-suite run.
