#Requires -Version 7.0
<#
.SYNOPSIS
  Idempotent Google Cloud + GitHub setup for the notification processor.

.DESCRIPTION
  Creates (or reuses) three service accounts. GitHub impersonates only the deploy
  account, from a Workload Identity pool that is separate from Hosting and Firestore.

  Least privilege (do not widen these):
  - notifications-runtime — Cloud Run runtime
      roles/datastore.user on the project
      roles/firebasecloudmessaging.admin on the project
        (sends FCM; the permission that matters is cloudmessaging.messages.create.
         There is no narrower predefined role. Do not grant roles/run.invoker.)
      No Workload Identity binding. GitHub must not impersonate this account.
  - notifications-deploy — GitHub Actions deploy via WIF
      roles/run.developer on the project (not project-wide run.admin)
      roles/serviceusage.serviceUsageConsumer on the project
      roles/artifactregistry.writer on the notifications repository only
        (not project-wide)
      roles/iam.serviceAccountUser on the runtime service account only
        (so Cloud Run can run as the runtime identity)
  - notifications-scheduler — Cloud Scheduler OIDC invoker
      roles/run.invoker on the Cloud Run service only (not project-wide)
      Cloud Scheduler service agent gets roles/iam.serviceAccountTokenCreator
        on this account only, so Scheduler can mint the OIDC token.
      No Workload Identity binding.
  - Firebase Hosting rewrite caller — Hosting has no Google service agent in
      this project (service-PROJECT_NUMBER@gcp-sa-firebasehosting does not exist,
      and firebasehosting.googleapis.com is not a valid identity producer).
      Official Hosting rewrites require unauthenticated Cloud Run invocations.
      Keep Cloud Run service notifications private. Public invoker is allowed
      only on notifications-api, and only after -AllowMemberApiPublicInvoker.
      That member service never serves /v1/tick.

  WIF pool github-actions-notifications, provider github-notifications.
  Attribute condition: .github/workflows/firebase-notifications.yml on main
  (push or workflow_dispatch). No pull_request. Built by
  scripts/wif-attribute-condition.mjs.

  The script also creates the Artifact Registry repository and a cleanup policy
  that keeps the 10 newest images and deletes versions older than 30 days.
  When the Cloud Run processor already exists, it binds the scheduler invoker,
  refuses allUsers on notifications, and creates the scheduler job paused.
  When notifications-api exists, it grants allUsers invoker on that service
  only if -AllowMemberApiPublicInvoker is set. With that switch, every check in
  scripts/notifications-exposure-guard.mjs must pass before this script changes
  anything: approved service names, a private processor, member mode on every
  serving revision, the reviewed image, and a live probe that finds no /v1/tick.
  The checks run again just before the grant and after it. A failure after the
  grant removes a binding this run added. It never resumes a paused job
  and never deploys a container. Hosting cannot rewrite to a missing Cloud Run
  service, so the member API deploy must happen before the Hosting rewrite can ship.
  `gcloud scheduler jobs run` requires the job to be ENABLED.

  This script does NOT deploy Cloud Run, change DNS, create a Firebase project,
  or set NOTIFICATIONS_PRODUCTION_DEPLOY. Automated contributors must not execute it.

.EXAMPLE
  pwsh -File scripts/setup-notifications-wif.ps1 -WhatIf

.EXAMPLE
  pwsh -File scripts/setup-notifications-wif.ps1 -AllowMemberApiPublicInvoker -WhatIf

  Runs the read-only public invocation checks and changes nothing.

.EXAMPLE
  pwsh -File scripts/setup-notifications-wif.ps1 -PrintAttributeCondition
#>

[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
  [string] $ProjectId = 'fyi-7fa4a',
  [string] $ProjectNumber = '314903008502',
  [string] $Region = 'us-central1',
  [string] $GitHubRepository = 'hyperfocus/1907.fyi',
  [string] $GitHubRepositoryId = '1499321256',
  [string] $RuntimeServiceAccountId = 'notifications-runtime',
  [string] $DeployServiceAccountId = 'notifications-deploy',
  [string] $SchedulerServiceAccountId = 'notifications-scheduler',
  [string] $PoolId = 'github-actions-notifications',
  [string] $ProviderId = 'github-notifications',
  [string] $RepositoryId = 'notifications',
  [string] $ServiceName = 'notifications',
  [string] $ApiServiceName = 'notifications-api',
  [string] $SchedulerJobId = 'notifications-tick',
  [switch] $AllowMemberApiPublicInvoker,
  [int] $KeepImageCount = 10,
  [switch] $SkipGitHubVariables,
  [switch] $PrintAttributeCondition
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-Command {
  param([Parameter(Mandatory = $true)][string] $Name)
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Required command not found: $Name"
  }
}

function Invoke-GCloud {
  param([Parameter(Mandatory = $true)][string[]] $Args)
  & gcloud @Args
  if ($LASTEXITCODE -ne 0) {
    throw "gcloud failed: gcloud $($Args -join ' ')"
  }
}

function Test-GCloudResource {
  param([Parameter(Mandatory = $true)][string[]] $Args)
  & gcloud @Args 1>$null 2>$null
  return ($LASTEXITCODE -eq 0)
}

# Read-only. Throws unless scripts/notifications-exposure-guard.mjs accepts the current state.
function Invoke-ExposureGuard {
  param([Parameter(Mandatory = $true)][string[]] $GuardArgs)
  & node (Join-Path $PSScriptRoot 'notifications-exposure-guard.mjs') @GuardArgs
  if ($LASTEXITCODE -ne 0) {
    throw "Notification exposure check refused: $($GuardArgs -join ' ')"
  }
}

function Get-NotificationsWifCondition {
  $builder = Join-Path $PSScriptRoot 'wif-attribute-condition.mjs'
  if (-not (Test-Path -LiteralPath $builder)) {
    throw "Missing CEL builder: $builder"
  }
  $printed = & node $builder --print --notifications
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($printed)) {
    throw 'Failed to build the notifications WIF attribute condition via scripts/wif-attribute-condition.mjs'
  }
  $condition = ($printed | Select-Object -Last 1).ToString().Trim()
  if ($condition -notmatch ' && ') {
    throw 'WIF attribute condition is missing && operators between CEL predicates'
  }
  if ($condition -match 'pull_request') {
    throw 'Notifications WIF condition must not allow pull_request'
  }
  if ($condition -notmatch 'firebase-notifications\.yml') {
    throw 'Notifications WIF condition must bind firebase-notifications.yml'
  }
  return $condition
}

$condition = Get-NotificationsWifCondition

if ($PrintAttributeCondition) {
  Write-Output $condition
  return
}

Assert-Command gcloud
Assert-Command node
if (-not $SkipGitHubVariables) {
  Assert-Command gh
}
Invoke-ExposureGuard @('targets', '--processor', $ServiceName, '--api', $ApiServiceName)
if ($AllowMemberApiPublicInvoker) {
  Assert-Command git
  if ($ProjectId -cne 'fyi-7fa4a' -or $Region -cne 'us-central1') {
    throw 'Public invocation is approved only for notifications-api in fyi-7fa4a, us-central1.'
  }
}

$runtimeSaEmail = "$RuntimeServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$deploySaEmail = "$DeployServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$schedulerSaEmail = "$SchedulerServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$poolResource = "projects/$ProjectNumber/locations/global/workloadIdentityPools/$PoolId"
$providerResource = "$poolResource/providers/$ProviderId"
$repositoryMember = "principalSet://iam.googleapis.com/$poolResource/attribute.repository_id/$GitHubRepositoryId"
$attributeMapping = 'google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.repository_owner=assertion.repository_owner,attribute.repository_owner_id=assertion.repository_owner_id,attribute.ref=assertion.ref,attribute.event_name=assertion.event_name,attribute.workflow=assertion.workflow,attribute.workflow_ref=assertion.workflow_ref'

# Runtime: datastore + FCM send. No run.invoker (the scheduler account has that on the service).
$runtimeRoles = @(
  'roles/datastore.user',
  'roles/firebasecloudmessaging.admin'
)

# Deploy: project roles. Repository writer and serviceAccountUser are bound on the resource.
# Prefer run.developer over project-wide run.admin. Creating/updating the service and
# revising traffic does not need setIamPolicy; the scheduler invoker binding is applied
# once by this setup script (project admin), not by the deploy service account.
$deployProjectRoles = @(
  'roles/run.developer',
  'roles/serviceusage.serviceUsageConsumer'
)

$apis = @(
  'iam.googleapis.com',
  'iamcredentials.googleapis.com',
  'cloudresourcemanager.googleapis.com',
  'sts.googleapis.com',
  'firebase.googleapis.com',
  'firestore.googleapis.com',
  'fcm.googleapis.com',
  'run.googleapis.com',
  'cloudscheduler.googleapis.com',
  'artifactregistry.googleapis.com',
  'firebasehosting.googleapis.com'
)

$cleanupPolicy = @"
[
  {
    "name": "keep-last-$KeepImageCount",
    "action": { "type": "Keep" },
    "mostRecentVersions": { "keepCount": $KeepImageCount }
  },
  {
    "name": "delete-older-than-30d",
    "action": { "type": "Delete" },
    "condition": { "olderThan": "30d", "tagState": "ANY" }
  }
]
"@

Write-Host 'Planned notification WIF setup (no Cloud Run deploy)'
Write-Host "  Project:                 $ProjectId ($ProjectNumber)"
Write-Host "  Region:                  $Region"
Write-Host "  Runtime SA:              $runtimeSaEmail"
Write-Host "  Deploy SA:               $deploySaEmail"
Write-Host "  Scheduler SA:            $schedulerSaEmail"
Write-Host "  Pool:                    $poolResource"
Write-Host "  Provider:                $providerResource"
Write-Host "  Condition:               $condition"
Write-Host "  Runtime IAM:             $($runtimeRoles -join ', ')"
Write-Host "  Deploy project IAM:      $($deployProjectRoles -join ', ')"
Write-Host "  Deploy repo IAM:         roles/artifactregistry.writer on ${RepositoryId} (${Region})"
Write-Host "  Deploy act-as:           roles/iam.serviceAccountUser on $runtimeSaEmail"
Write-Host "  Scheduler IAM:           roles/run.invoker on Cloud Run service $ServiceName only"
Write-Host "  Scheduler token mint:    roles/iam.serviceAccountTokenCreator for service-${ProjectNumber}@gcp-sa-cloudscheduler.iam.gserviceaccount.com on $schedulerSaEmail only"
Write-Host "  Processor IAM:           private. $ServiceName never grants allUsers. Scheduler invoker only."
Write-Host "  Member API IAM:          $ApiServiceName may grant allUsers invoker only with -AllowMemberApiPublicInvoker"
Write-Host "  Hosting IAM:             classic Hosting has no service agent in this project; rewrite targets $ApiServiceName"
Write-Host "  Image cleanup:           keep last $KeepImageCount; delete versions older than 30 days"
Write-Host "  Cost controls:           min instances 0, max 2, 5-minute ticks, target about `$5/month, `$23 budget alert"
Write-Host ''
Write-Host 'Required GitHub repository variables'
Write-Host '  Set by this script (identity only):'
Write-Host "    GCP_NOTIFICATIONS_WORKLOAD_IDENTITY_PROVIDER=$providerResource"
Write-Host "    NOTIFICATIONS_DEPLOY_SERVICE_ACCOUNT=$deploySaEmail"
Write-Host "    NOTIFICATIONS_RUNTIME_SERVICE_ACCOUNT=$runtimeSaEmail"
Write-Host "    NOTIFICATIONS_SCHEDULER_SERVICE_ACCOUNT=$schedulerSaEmail"
Write-Host '  Scott sets these gates. This script does not write them:'
Write-Host '    NOTIFICATIONS_PRODUCTION_DEPLOY=true    # required before any Cloud Run deploy'
Write-Host '    NOTIFICATIONS_DEPLOY_ENABLED=true       # required before a push to main may deploy'
Write-Host '    NOTIFICATIONS_DRY_RUN=true              # leave true until a dry-run tick is reviewed'
Write-Host '    NOTIFICATIONS_KILL_SWITCH=true          # emergency only; CI never sets false'
Write-Host '    PUBLIC_FIREBASE_VAPID_KEY=<public key>  # Web Push PUBLIC key only; never the private key'
Write-Host '  No GitHub secrets. Do not create a service-account JSON key.'
Write-Host ''
Write-Host 'This pool is separate from github-actions and github-actions-firestore.'
Write-Host 'Preview workflows cannot impersonate the notifications deploy account.'
Write-Host 'This does not deploy Cloud Run, send FCM, change DNS, or create a Firebase project.'
Write-Host ''
Write-Host 'Artifact Registry cleanup policy:'
Write-Host $cleanupPolicy
Write-Host ''

if ($AllowMemberApiPublicInvoker) {
  Write-Host 'Checking that notifications-api is safe to make public. Nothing has been changed yet...'
  Invoke-ExposureGuard @('member-api', '--probe', 'identity')
}

if (-not $PSCmdlet.ShouldProcess($ProjectId, 'Configure notification WIF, Artifact Registry, and paused scheduler')) {
  Write-Host 'Dry run only (-WhatIf / confirmation declined). Re-run without -WhatIf after approval.'
  return
}

Write-Host 'Verifying gcloud project identity...'
$describedNumber = (& gcloud projects describe $ProjectId --format 'value(projectNumber)' 2>$null)
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($describedNumber)) {
  throw "Unable to describe project $ProjectId. Confirm gcloud auth and project access."
}
$describedNumber = $describedNumber.Trim()
if ($describedNumber -ne $ProjectNumber) {
  throw "Project number mismatch for ${ProjectId}: expected $ProjectNumber, gcloud reported $describedNumber"
}
Invoke-GCloud @('config', 'set', 'project', $ProjectId, '--quiet')
Invoke-GCloud (@('services', 'enable') + $apis + @('--project', $ProjectId))

function Ensure-ServiceAccount {
  param([string] $Id, [string] $Email, [string] $DisplayName, [string] $Description, [string[]] $Roles)
  if (Test-GCloudResource @('iam', 'service-accounts', 'describe', $Email, '--project', $ProjectId)) {
    Write-Host "  Service account already exists: $Email"
  }
  else {
    Invoke-GCloud @(
      'iam', 'service-accounts', 'create', $Id,
      '--project', $ProjectId,
      '--display-name', $DisplayName,
      '--description', $Description
    )
  }
  foreach ($role in $Roles) {
    Invoke-GCloud @(
      'projects', 'add-iam-policy-binding', $ProjectId,
      '--member', "serviceAccount:$Email",
      '--role', $role,
      '--condition', 'None',
      '--quiet'
    )
  }
}

Write-Host 'Ensuring notification service accounts...'
Ensure-ServiceAccount -Id $RuntimeServiceAccountId -Email $runtimeSaEmail `
  -DisplayName 'Notification Cloud Run runtime' `
  -Description 'Firestore and FCM for the notification processor. Not a GitHub identity.' `
  -Roles $runtimeRoles
Ensure-ServiceAccount -Id $DeployServiceAccountId -Email $deploySaEmail `
  -DisplayName 'Notification GitHub deploy' `
  -Description 'Cloud Run deploy via WIF from firebase-notifications.yml on main only.' `
  -Roles $deployProjectRoles
Ensure-ServiceAccount -Id $SchedulerServiceAccountId -Email $schedulerSaEmail `
  -DisplayName 'Notification Scheduler invoker' `
  -Description 'OIDC invoker for the notification Cloud Run service. Not a GitHub identity.' `
  -Roles @()

Write-Host 'Binding deploy account as the runtime service account user...'
Invoke-GCloud @(
  'iam', 'service-accounts', 'add-iam-policy-binding', $runtimeSaEmail,
  '--project', $ProjectId,
  '--role', 'roles/iam.serviceAccountUser',
  '--member', "serviceAccount:$deploySaEmail",
  '--quiet'
)

$schedulerAgentEmail = "service-$ProjectNumber@gcp-sa-cloudscheduler.iam.gserviceaccount.com"
Write-Host 'Allowing the Cloud Scheduler service agent to mint OIDC tokens for the scheduler account...'
Invoke-GCloud @(
  'iam', 'service-accounts', 'add-iam-policy-binding', $schedulerSaEmail,
  '--project', $ProjectId,
  '--role', 'roles/iam.serviceAccountTokenCreator',
  '--member', "serviceAccount:$schedulerAgentEmail",
  '--quiet'
)

function Ensure-WorkloadIdentityPool {
  param([string] $Id, [string] $DisplayName)
  if (Test-GCloudResource @(
      'iam', 'workload-identity-pools', 'describe', $Id,
      '--project', $ProjectId,
      '--location', 'global'
    )) {
    Write-Host "  Pool already exists: $Id"
  }
  else {
    Invoke-GCloud @(
      'iam', 'workload-identity-pools', 'create', $Id,
      '--project', $ProjectId,
      '--location', 'global',
      '--display-name', $DisplayName
    )
  }
}

Write-Host 'Ensuring Workload Identity Pool...'
Ensure-WorkloadIdentityPool -Id $PoolId -DisplayName 'GitHub Actions notifications'

if (Test-GCloudResource @(
    'iam', 'workload-identity-pools', 'providers', 'describe', $ProviderId,
    '--project', $ProjectId,
    '--location', 'global',
    '--workload-identity-pool', $PoolId
  )) {
  Write-Host "  Provider $ProviderId exists; updating attribute mapping and condition..."
  Invoke-GCloud @(
    'iam', 'workload-identity-pools', 'providers', 'update-oidc', $ProviderId,
    '--project', $ProjectId,
    '--location', 'global',
    '--workload-identity-pool', $PoolId,
    '--display-name', 'GitHub notifications',
    '--issuer-uri', 'https://token.actions.githubusercontent.com',
    '--attribute-mapping', $attributeMapping,
    '--attribute-condition', $condition
  )
}
else {
  Invoke-GCloud @(
    'iam', 'workload-identity-pools', 'providers', 'create-oidc', $ProviderId,
    '--project', $ProjectId,
    '--location', 'global',
    '--workload-identity-pool', $PoolId,
    '--display-name', 'GitHub notifications',
    '--issuer-uri', 'https://token.actions.githubusercontent.com',
    '--attribute-mapping', $attributeMapping,
    '--attribute-condition', $condition
  )
}

Write-Host 'Binding the repository principal to the deploy service account only...'
Invoke-GCloud @(
  'iam', 'service-accounts', 'add-iam-policy-binding', $deploySaEmail,
  '--project', $ProjectId,
  '--role', 'roles/iam.workloadIdentityUser',
  '--member', $repositoryMember,
  '--quiet'
)

Write-Host 'Ensuring Artifact Registry repository and cleanup policy...'
if (Test-GCloudResource @(
    'artifacts', 'repositories', 'describe', $RepositoryId,
    '--project', $ProjectId,
    '--location', $Region
  )) {
  Write-Host "  Repository already exists: $RepositoryId"
}
else {
  Invoke-GCloud @(
    'artifacts', 'repositories', 'create', $RepositoryId,
    '--project', $ProjectId,
    '--location', $Region,
    '--repository-format', 'docker',
    '--description', '1907.fyi notification processor images'
  )
}
Invoke-GCloud @(
  'artifacts', 'repositories', 'add-iam-policy-binding', $RepositoryId,
  '--project', $ProjectId,
  '--location', $Region,
  '--member', "serviceAccount:$deploySaEmail",
  '--role', 'roles/artifactregistry.writer',
  '--quiet'
)

$policyFile = Join-Path ([System.IO.Path]::GetTempPath()) "notifications-cleanup-$ProjectId.json"
Set-Content -LiteralPath $policyFile -Value $cleanupPolicy -Encoding utf8
try {
  Invoke-GCloud @(
    'artifacts', 'repositories', 'set-cleanup-policies', $RepositoryId,
    '--project', $ProjectId,
    '--location', $Region,
    '--policy', $policyFile,
    '--quiet'
  )
}
finally {
  Remove-Item -LiteralPath $policyFile -ErrorAction SilentlyContinue
}

$hostingSaEmail = "service-$ProjectNumber@gcp-sa-firebasehosting.iam.gserviceaccount.com"

Write-Host 'Checking whether a Firebase Hosting service identity exists...'
$hostingIdentityPresent = Test-GCloudResource @(
  'iam', 'service-accounts', 'describe', $hostingSaEmail,
  '--project', $ProjectId
)
if ($hostingIdentityPresent) {
  Write-Host "  Hosting service identity ready: $hostingSaEmail"
}
else {
  Write-Host "  Hosting service identity is absent: $hostingSaEmail"
  Write-Host '  firebasehosting.googleapis.com is not a service-identity producer in this project.'
  Write-Host '  Scheduler setup continues. Do not grant allUsers on the private processor.'
}

Write-Host 'Binding scheduler invoker when the private Cloud Run processor exists...'
$serviceUrl = ''
if (Test-GCloudResource @(
    'run', 'services', 'describe', $ServiceName,
    '--project', $ProjectId,
    '--region', $Region
  )) {
  Invoke-GCloud @(
    'run', 'services', 'add-iam-policy-binding', $ServiceName,
    '--project', $ProjectId,
    '--region', $Region,
    '--member', "serviceAccount:$schedulerSaEmail",
    '--role', 'roles/run.invoker',
    '--quiet'
  )
  if ($hostingIdentityPresent) {
    Write-Host "  Hosting identity $hostingSaEmail exists, but Hosting rewrites cannot pass IAM tokens."
    Write-Host '  Leaving the private processor unbound from Hosting. Test-push uses notifications-api.'
  }
  else {
    Write-Host '  Skipped Hosting invoker bind because the Hosting service identity does not exist.'
  }
  # The processor must stay private. This throws when it is not.
  Invoke-ExposureGuard @('processor')
  $serviceUrl = (& gcloud run services describe $ServiceName --project $ProjectId --region $Region --format 'value(status.url)').Trim()
}
else {
  Write-Host "  Cloud Run service $ServiceName is not deployed yet."
  Write-Host '  After the first gated dry-run deploy, re-run this script to bind roles/run.invoker for the scheduler, then create the paused scheduler job.'
  Write-Host "  gcloud run services add-iam-policy-binding $ServiceName --project $ProjectId --region $Region --member serviceAccount:$schedulerSaEmail --role roles/run.invoker"
  Write-Host '  Do not grant allUsers on the private processor. Hosting rewrite deploy fails until notifications-api exists.'
}

Write-Host 'Checking the member test-push Cloud Run service...'
if (Test-GCloudResource @(
    'run', 'services', 'describe', $ApiServiceName,
    '--project', $ProjectId,
    '--region', $Region
  )) {
  $apiIam = (& gcloud run services get-iam-policy $ApiServiceName --project $ProjectId --region $Region --format json)
  if ($LASTEXITCODE -ne 0) {
    throw "Unable to read IAM policy for Cloud Run service $ApiServiceName"
  }
  if ($apiIam -match 'allAuthenticatedUsers') {
    throw "Cloud Run service $ApiServiceName must not grant allAuthenticatedUsers."
  }
  $apiIsPublic = [bool]($apiIam -match 'allUsers')
  if ($AllowMemberApiPublicInvoker) {
    # Earlier steps take time, so check again immediately before the grant.
    Invoke-ExposureGuard @('member-api', '--probe', 'identity')
    $publicInvokerArgs = @(
      $ApiServiceName,
      '--project', $ProjectId,
      '--region', $Region,
      '--member', 'allUsers',
      '--role', 'roles/run.invoker',
      '--quiet'
    )
    if (-not $apiIsPublic) {
      Invoke-GCloud (@('run', 'services', 'add-iam-policy-binding') + $publicInvokerArgs)
    }
    try {
      # Re-reads both IAM policies: the processor must still be private and only the member API public.
      Invoke-ExposureGuard @('member-api', '--require-public', '--probe', 'identity')
    }
    catch {
      if (-not $apiIsPublic) {
        Write-Host "  Removing the allUsers binding this run added to $ApiServiceName..."
        Invoke-GCloud (@('run', 'services', 'remove-iam-policy-binding') + $publicInvokerArgs)
      }
      throw
    }
    Write-Host "  $ApiServiceName is the only public notification service. Application auth still requires a Firebase ID token."
  }
  elseif (-not $apiIsPublic) {
    Write-Host "  $ApiServiceName is still private. Official Hosting rewrites need unauthenticated Cloud Run invocations."
    Write-Host '  After Scott approves that IAM change, re-run with -AllowMemberApiPublicInvoker.'
  }
  else {
    Invoke-ExposureGuard @('member-api')
    Write-Host "  $ApiServiceName already allows unauthenticated Cloud Run invocations. Application auth remains required."
  }
}
else {
  Write-Host "  Cloud Run service $ApiServiceName is not deployed yet."
  Write-Host '  After the gated deploy creates it, re-run this script. Hosting rewrite cannot ship until that service exists.'
}

if ($serviceUrl) {
  # Shared job fields. Header flags differ: create uses --headers, update uses --update-headers.
  $jobBaseArgs = @(
    '--project', $ProjectId,
    '--location', $Region,
    '--schedule', '*/5 * * * *',
    '--time-zone', 'Etc/UTC',
    '--uri', "$serviceUrl/v1/tick",
    '--http-method', 'POST',
    '--message-body', '{}',
    '--oidc-service-account-email', $schedulerSaEmail,
    '--oidc-token-audience', $serviceUrl,
    '--attempt-deadline', '60s',
    '--max-retry-attempts', '0',
    '--quiet'
  )
  if (Test-GCloudResource @(
      'scheduler', 'jobs', 'describe', $SchedulerJobId,
      '--project', $ProjectId,
      '--location', $Region
    )) {
    Write-Host "  Updating scheduler job $SchedulerJobId without changing pause state..."
    Invoke-GCloud (@(
        'scheduler', 'jobs', 'update', 'http', $SchedulerJobId
      ) + $jobBaseArgs + @('--update-headers', 'Content-Type=application/json'))
  }
  else {
    Write-Host "  Creating scheduler job $SchedulerJobId and pausing it..."
    Invoke-GCloud (@(
        'scheduler', 'jobs', 'create', 'http', $SchedulerJobId
      ) + $jobBaseArgs + @('--headers', 'Content-Type=application/json'))
    Invoke-GCloud @(
      'scheduler', 'jobs', 'pause', $SchedulerJobId,
      '--project', $ProjectId,
      '--location', $Region,
      '--quiet'
    )
    Write-Host '  Job is paused. Resume it only after a dry-run tick looks right.'
  }
}
else {
  Write-Host 'Scheduler job was not created because the Cloud Run URL is not available yet.'
  Write-Host "After deploy: gcloud scheduler jobs create http $SchedulerJobId --project $ProjectId --location $Region --schedule `"*/5 * * * *`" --time-zone Etc/UTC --uri <SERVICE_URL>/v1/tick --http-method POST --message-body '{}' --headers Content-Type=application/json --oidc-service-account-email $schedulerSaEmail --oidc-token-audience <SERVICE_URL> --attempt-deadline 60s --max-retry-attempts 0"
  Write-Host "Then pause it: gcloud scheduler jobs pause $SchedulerJobId --project $ProjectId --location $Region"
}

if (-not $SkipGitHubVariables) {
  Write-Host "Setting GitHub Actions identity variables on $GitHubRepository..."
  & gh variable set GCP_NOTIFICATIONS_WORKLOAD_IDENTITY_PROVIDER --repo $GitHubRepository --body $providerResource
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set GCP_NOTIFICATIONS_WORKLOAD_IDENTITY_PROVIDER' }
  & gh variable set NOTIFICATIONS_DEPLOY_SERVICE_ACCOUNT --repo $GitHubRepository --body $deploySaEmail
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set NOTIFICATIONS_DEPLOY_SERVICE_ACCOUNT' }
  & gh variable set NOTIFICATIONS_RUNTIME_SERVICE_ACCOUNT --repo $GitHubRepository --body $runtimeSaEmail
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set NOTIFICATIONS_RUNTIME_SERVICE_ACCOUNT' }
  & gh variable set NOTIFICATIONS_SCHEDULER_SERVICE_ACCOUNT --repo $GitHubRepository --body $schedulerSaEmail
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set NOTIFICATIONS_SCHEDULER_SERVICE_ACCOUNT' }
  Write-Host 'Gate variables were not modified.'
}
else {
  Write-Host 'Skipped GitHub variable updates (-SkipGitHubVariables).'
}

Write-Host ''
Write-Host 'Setup complete. This did not deploy Cloud Run and did not enable production sends.'
Write-Host "Provider: $providerResource"
Write-Host 'Scott still sets NOTIFICATIONS_PRODUCTION_DEPLOY and NOTIFICATIONS_DRY_RUN. See docs/NOTIFICATIONS.md.'
Write-Host 'Confirm the Cloud Billing budget alert at $23. This script does not create or change budgets.'
Write-Host 'Do not send a membership-wide notification. Acceptance stays limited to Scott''s current device after live delivery is approved.'
