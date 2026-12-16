#Requires -Version 7.0
<#
.SYNOPSIS
  Idempotent Google Cloud + GitHub setup for Firebase Hosting deploys from GitHub Actions.

.DESCRIPTION
  Enables required APIs, creates (or reuses) a deploy service account, grants Hosting IAM roles,
  creates a Workload Identity Pool and GitHub OIDC provider bound to hyperfocus/1907.fyi,
  allows that repository to impersonate the service account, and sets GitHub Actions
  repository variables used by .github/workflows/firebase-hosting.yml.

  Uses Workload Identity Federation with service-account impersonation so GitHub Actions
  receives short-lived credentials. No permanent service-account JSON key is created.

  This script does NOT deploy the site, change DNS, or create a Firebase project.
  Review with -WhatIf, then run only with explicit human approval.

.EXAMPLE
  pwsh -File scripts/setup-firebase-hosting-wif.ps1 -WhatIf

.EXAMPLE
  pwsh -File scripts/setup-firebase-hosting-wif.ps1

.NOTES
  Prerequisites:
  - gcloud CLI authenticated with permission to administer project fyi-7fa4a
  - gh CLI authenticated with admin access to hyperfocus/1907.fyi (unless -SkipGitHubVariables)
  - Firebase Hosting already enabled for project/site fyi-7fa4a
#>

[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
  [string] $ProjectId = 'fyi-7fa4a',
  [string] $ProjectNumber = '314903008502',
  [string] $HostingSite = 'fyi-7fa4a',
  [string] $GitHubRepository = 'hyperfocus/1907.fyi',
  # Immutable GitHub identifiers (prefer these over renamable owner/repo strings).
  [string] $GitHubRepositoryId = '1499321256',
  [string] $GitHubOwnerId = '969214',
  [string] $ServiceAccountId = 'firebase-hosting-deploy',
  [string] $PoolId = 'github-actions',
  [string] $ProviderId = 'github',
  [string] $PoolDisplayName = 'GitHub Actions',
  [string] $ProviderDisplayName = 'GitHub',
  # Path inside the repo; paired with workflow_ref (immutable file path), not the mutable workflow display name.
  [string] $TrustedWorkflowPath = '.github/workflows/firebase-hosting.yml',
  [switch] $SkipGitHubVariables,
  # Emit the CEL attribute condition and exit (used by regression tests).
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

function Get-FirebaseHostingWifAttributeCondition {
  param(
    [Parameter(Mandatory = $true)][string] $RepositoryId,
    [Parameter(Mandatory = $true)][string] $OwnerId,
    [Parameter(Mandatory = $true)][string] $Repository,
    [Parameter(Mandatory = $true)][string] $WorkflowPath
  )

  # Prefer the shared Node builder so Linux CI and this script cannot drift.
  $builder = Join-Path $PSScriptRoot 'wif-attribute-condition.mjs'
  if (-not (Test-Path -LiteralPath $builder)) {
    throw "Missing CEL builder: $builder"
  }
  $printed = & node $builder --print
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($printed)) {
    throw 'Failed to build WIF attribute condition via scripts/wif-attribute-condition.mjs'
  }
  $condition = ($printed | Select-Object -Last 1).ToString().Trim()

  $expectedPrefix = "assertion.repository_id=='$RepositoryId' && assertion.repository_owner_id=='$OwnerId' && (assertion.workflow_ref.startsWith('$Repository/$WorkflowPath@') || assertion.workflow_ref.startsWith('$Repository/.github/workflows/firebase-firestore.yml@'))"
  if (-not $condition.StartsWith($expectedPrefix)) {
    throw "WIF attribute condition does not match the requested repository/workflow ids.`nExpected prefix: $expectedPrefix`nActual: $condition"
  }
  if ($condition -notmatch ' && ') {
    throw 'WIF attribute condition is missing && operators between CEL predicates'
  }
  return $condition
}

$serviceAccountEmail = "$ServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$poolResource = "projects/$ProjectNumber/locations/global/workloadIdentityPools/$PoolId"
$providerResource = "$poolResource/providers/$ProviderId"
# Immutable repo/owner IDs + workflow_ref + trusted events. One Hosting deploy
# service account is shared by preview channels and live deploys — see docs/DEPLOYMENT.md.
$attributeCondition = Get-FirebaseHostingWifAttributeCondition `
  -RepositoryId $GitHubRepositoryId `
  -OwnerId $GitHubOwnerId `
  -Repository $GitHubRepository `
  -WorkflowPath $TrustedWorkflowPath

if ($PrintAttributeCondition) {
  Write-Output $attributeCondition
  return
}

Assert-Command gcloud
if (-not $SkipGitHubVariables) {
  Assert-Command gh
}

$member = "principalSet://iam.googleapis.com/$poolResource/attribute.repository_id/$GitHubRepositoryId"
$attributeMapping = 'google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.repository_owner=assertion.repository_owner,attribute.repository_owner_id=assertion.repository_owner_id,attribute.ref=assertion.ref,attribute.event_name=assertion.event_name,attribute.workflow=assertion.workflow,attribute.workflow_ref=assertion.workflow_ref'

# Hosting plus least-privilege Firestore rules/index deploy. Do not grant
# roles/firebase.admin. Applying these roles still requires explicit owner approval
# when this script is run — automated contributors must not execute it.
$roles = @(
  'roles/firebasehosting.admin',
  'roles/firebaserules.admin',
  'roles/datastore.indexAdmin',
  'roles/serviceusage.serviceUsageConsumer',
  'roles/firebase.viewer'
)

$apis = @(
  'iam.googleapis.com',
  'iamcredentials.googleapis.com',
  'cloudresourcemanager.googleapis.com',
  'sts.googleapis.com',
  'firebase.googleapis.com',
  'firebasehosting.googleapis.com'
)

Write-Host 'Planned Firebase Hosting WIF setup'
Write-Host "  Project:              $ProjectId"
Write-Host "  Project number:       $ProjectNumber"
Write-Host "  Hosting site:         $HostingSite"
Write-Host "  GitHub repository:    $GitHubRepository (id $GitHubRepositoryId, owner id $GitHubOwnerId)"
Write-Host "  Service account:      $serviceAccountEmail"
Write-Host "  Workload Identity:    $providerResource"
Write-Host "  Trusted workflow_ref: $GitHubRepository/$TrustedWorkflowPath@"
Write-Host "  Attribute condition:  $attributeCondition"
Write-Host '  Trust boundary:       one SA for preview + live Hosting (no second GCP project)'
Write-Host "  IAM roles:            $($roles -join ', ')"
Write-Host "  APIs:                 $($apis -join ', ')"
Write-Host "  GitHub variables:     GCP_WORKLOAD_IDENTITY_PROVIDER, FIREBASE_DEPLOY_SERVICE_ACCOUNT, FIREBASE_PROJECT_ID, FIREBASE_HOSTING_SITE"
Write-Host "  Skip GitHub vars:     $SkipGitHubVariables"
Write-Host ''
Write-Host 'This does not deploy Hosting, change DNS, or create a Firebase project.'
Write-Host ''

if (-not $PSCmdlet.ShouldProcess($ProjectId, 'Configure Firebase Hosting WIF for GitHub Actions')) {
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
Write-Host "  Confirmed project number $describedNumber"

Write-Host 'Setting active gcloud project...'
Invoke-GCloud @('config', 'set', 'project', $ProjectId, '--quiet')

Write-Host 'Enabling required APIs (idempotent)...'
Invoke-GCloud (@('services', 'enable') + $apis + @('--project', $ProjectId))

Write-Host 'Ensuring deploy service account exists...'
if (Test-GCloudResource @('iam', 'service-accounts', 'describe', $serviceAccountEmail, '--project', $ProjectId)) {
  Write-Host "  Service account already exists: $serviceAccountEmail"
}
else {
  Invoke-GCloud @(
    'iam', 'service-accounts', 'create', $ServiceAccountId,
    '--project', $ProjectId,
    '--display-name', 'Firebase Hosting GitHub deploy',
    '--description', 'Short-lived deploys from GitHub Actions via Workload Identity Federation'
  )
}

Write-Host 'Granting least-privilege IAM roles on the project (idempotent)...'
foreach ($role in $roles) {
  Invoke-GCloud @(
    'projects', 'add-iam-policy-binding', $ProjectId,
    '--member', "serviceAccount:$serviceAccountEmail",
    '--role', $role,
    '--condition', 'None',
    '--quiet'
  )
}

Write-Host 'Ensuring Workload Identity Pool exists...'
if (Test-GCloudResource @(
    'iam', 'workload-identity-pools', 'describe', $PoolId,
    '--project', $ProjectId,
    '--location', 'global'
  )) {
  Write-Host "  Pool already exists: $PoolId"
}
else {
  Invoke-GCloud @(
    'iam', 'workload-identity-pools', 'create', $PoolId,
    '--project', $ProjectId,
    '--location', 'global',
    '--display-name', $PoolDisplayName
  )
}

Write-Host 'Ensuring GitHub OIDC provider exists...'
$providerArgs = @(
  'iam', 'workload-identity-pools', 'providers', 'describe', $ProviderId,
  '--project', $ProjectId,
  '--location', 'global',
  '--workload-identity-pool', $PoolId
)
if (Test-GCloudResource $providerArgs) {
  Write-Host '  Provider already exists; updating attribute mapping and condition...'
  Invoke-GCloud @(
    'iam', 'workload-identity-pools', 'providers', 'update-oidc', $ProviderId,
    '--project', $ProjectId,
    '--location', 'global',
    '--workload-identity-pool', $PoolId,
    '--display-name', $ProviderDisplayName,
    '--issuer-uri', 'https://token.actions.githubusercontent.com',
    '--attribute-mapping', $attributeMapping,
    '--attribute-condition', $attributeCondition
  )
}
else {
  Invoke-GCloud @(
    'iam', 'workload-identity-pools', 'providers', 'create-oidc', $ProviderId,
    '--project', $ProjectId,
    '--location', 'global',
    '--workload-identity-pool', $PoolId,
    '--display-name', $ProviderDisplayName,
    '--issuer-uri', 'https://token.actions.githubusercontent.com',
    '--attribute-mapping', $attributeMapping,
    '--attribute-condition', $attributeCondition
  )
}

Write-Host 'Binding repository principals to the deploy service account (impersonation)...'
Invoke-GCloud @(
  'iam', 'service-accounts', 'add-iam-policy-binding', $serviceAccountEmail,
  '--project', $ProjectId,
  '--role', 'roles/iam.workloadIdentityUser',
  '--member', $member,
  '--quiet'
)

if (-not $SkipGitHubVariables) {
  Write-Host "Setting GitHub Actions variables on $GitHubRepository..."
  & gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER --repo $GitHubRepository --body $providerResource
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set GCP_WORKLOAD_IDENTITY_PROVIDER' }
  & gh variable set FIREBASE_DEPLOY_SERVICE_ACCOUNT --repo $GitHubRepository --body $serviceAccountEmail
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set FIREBASE_DEPLOY_SERVICE_ACCOUNT' }
  & gh variable set FIREBASE_PROJECT_ID --repo $GitHubRepository --body $ProjectId
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set FIREBASE_PROJECT_ID' }
  & gh variable set FIREBASE_HOSTING_SITE --repo $GitHubRepository --body $HostingSite
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set FIREBASE_HOSTING_SITE' }
}
else {
  Write-Host 'Skipped GitHub variable updates (-SkipGitHubVariables).'
  Write-Host "  Set GCP_WORKLOAD_IDENTITY_PROVIDER=$providerResource"
  Write-Host "  Set FIREBASE_DEPLOY_SERVICE_ACCOUNT=$serviceAccountEmail"
  Write-Host "  Set FIREBASE_PROJECT_ID=$ProjectId"
  Write-Host "  Set FIREBASE_HOSTING_SITE=$HostingSite"
}

Write-Host ''
Write-Host 'Setup complete. Next steps (manual):'
Write-Host "1. Confirm Hosting site $HostingSite exists in Firebase project $ProjectId"
Write-Host '2. Open a pull request into main and confirm the preview channel comment appears'
Write-Host '3. Merge to main (or run workflow_dispatch on main) for the live channel'
Write-Host '4. Connect custom domain 1907.fyi in the Firebase console when ready'
Write-Host ''
Write-Host 'Provider resource:'
Write-Host "  $providerResource"
Write-Host 'Service account:'
Write-Host "  $serviceAccountEmail"
