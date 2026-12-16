#Requires -Version 7.0
<#
.SYNOPSIS
  Idempotent Google Cloud + GitHub setup for Firebase Hosting deploys from GitHub Actions.

.DESCRIPTION
  Enables required APIs, creates (or reuses) a deploy service account, grants Hosting IAM roles,
  creates a Workload Identity Pool and GitHub OIDC provider, binds repository principals to the
  service account, and sets GitHub Actions repository variables.

  This script does NOT deploy the site, change DNS, or create a Firebase project.
  Review the plan, then run it only with explicit approval.

.NOTES
  Prerequisites:
  - gcloud CLI authenticated with permission to administer project fyi-7fa4a
  - gh CLI authenticated with admin access to hyperfocus/1907.fyi
  - Firebase Hosting already enabled for project/site fyi-7fa4a
#>

[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string] $ProjectId = 'fyi-7fa4a',
  [string] $ProjectNumber = '314903008502',
  [string] $HostingSite = 'fyi-7fa4a',
  [string] $GitHubRepository = 'hyperfocus/1907.fyi',
  [string] $ServiceAccountId = 'firebase-hosting-deploy',
  [string] $PoolId = 'github-actions',
  [string] $ProviderId = 'github',
  [string] $PoolDisplayName = 'GitHub Actions',
  [string] $ProviderDisplayName = 'GitHub',
  [switch] $SkipGitHubVariables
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

Assert-Command gcloud
if (-not $SkipGitHubVariables) {
  Assert-Command gh
}

$serviceAccountEmail = "$ServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$poolResource = "projects/$ProjectNumber/locations/global/workloadIdentityPools/$PoolId"
$providerResource = "$poolResource/providers/$ProviderId"
$attributeCondition = "assertion.repository=='$GitHubRepository'"
$member = "principalSet://iam.googleapis.com/$poolResource/attribute.repository/$GitHubRepository"

Write-Host "Project:              $ProjectId ($ProjectNumber)"
Write-Host "Hosting site:         $HostingSite"
Write-Host "GitHub repository:    $GitHubRepository"
Write-Host "Service account:      $serviceAccountEmail"
Write-Host "Workload Identity:    $providerResource"
Write-Host "Attribute condition:  $attributeCondition"
Write-Host ""

if (-not $PSCmdlet.ShouldProcess($ProjectId, 'Configure Firebase Hosting WIF for GitHub Actions')) {
  Write-Host 'Dry run only. Re-run without -WhatIf after approval.'
  return
}

Write-Host 'Setting active gcloud project...'
Invoke-GCloud @('config', 'set', 'project', $ProjectId, '--quiet')

$apis = @(
  'iam.googleapis.com',
  'iamcredentials.googleapis.com',
  'cloudresourcemanager.googleapis.com',
  'sts.googleapis.com',
  'firebase.googleapis.com',
  'firebasehosting.googleapis.com'
)

Write-Host 'Enabling required APIs (idempotent)...'
Invoke-GCloud (@('services', 'enable') + $apis + @('--project', $ProjectId))

Write-Host 'Ensuring deploy service account exists...'
if (Test-GCloudResource @('iam', 'service-accounts', 'describe', $serviceAccountEmail, '--project', $ProjectId)) {
  Write-Host "Service account already exists: $serviceAccountEmail"
}
else {
  Invoke-GCloud @(
    'iam', 'service-accounts', 'create', $ServiceAccountId,
    '--project', $ProjectId,
    '--display-name', 'Firebase Hosting GitHub deploy',
    '--description', 'Short-lived deploys from GitHub Actions via Workload Identity Federation'
  )
}

$roles = @(
  'roles/firebasehosting.admin',
  'roles/serviceusage.serviceUsageConsumer',
  'roles/firebase.viewer'
)

Write-Host 'Granting least-privilege IAM roles on the project...'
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
  Write-Host "Pool already exists: $PoolId"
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
  Write-Host "Provider already exists; updating attribute mapping and condition..."
  Invoke-GCloud @(
    'iam', 'workload-identity-pools', 'providers', 'update-oidc', $ProviderId,
    '--project', $ProjectId,
    '--location', 'global',
    '--workload-identity-pool', $PoolId,
    '--display-name', $ProviderDisplayName,
    '--issuer-uri', 'https://token.actions.githubusercontent.com',
    '--attribute-mapping', 'google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.repository_owner=assertion.repository_owner,attribute.ref=assertion.ref,attribute.event_name=assertion.event_name',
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
    '--attribute-mapping', 'google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.repository_owner=assertion.repository_owner,attribute.ref=assertion.ref,attribute.event_name=assertion.event_name',
    '--attribute-condition', $attributeCondition
  )
}

Write-Host 'Binding repository principals to the deploy service account...'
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

Write-Host ''
Write-Host 'Setup complete. Next steps (manual):'
Write-Host '1. Confirm Hosting site' $HostingSite 'exists in Firebase project' $ProjectId
Write-Host '2. Open a pull request into main and confirm the preview channel comment appears'
Write-Host '3. Merge to main (or run workflow_dispatch on main) for the live channel'
Write-Host '4. Connect custom domain 1907.fyi in the Firebase console when ready'
Write-Host ''
Write-Host 'Provider resource:'
Write-Host "  $providerResource"
Write-Host 'Service account:'
Write-Host "  $serviceAccountEmail"
