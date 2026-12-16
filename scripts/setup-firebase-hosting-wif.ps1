#Requires -Version 7.0
<#
.SYNOPSIS
  Idempotent Google Cloud + GitHub setup for Firebase Hosting and Firestore deploys.

.DESCRIPTION
  Creates (or reuses) two deploy service accounts:
  - firebase-hosting-deploy — Hosting preview + live (may run on pull_request)
  - firebase-firestore-deploy — production Firestore rules/indexes only (main branch)

  Creates two Workload Identity Pools with separate OIDC providers and attribute
  conditions so preview Hosting credentials cannot impersonate the Firestore deploy SA:
  - github-actions — Hosting preview + live
  - github-actions-firestore — production Firestore only

  This script does NOT deploy the site, change DNS, create a Firebase project, or run
  without explicit human approval. Automated contributors must not execute it.

.EXAMPLE
  pwsh -File scripts/setup-firebase-hosting-wif.ps1 -WhatIf

.EXAMPLE
  pwsh -File scripts/setup-firebase-hosting-wif.ps1 -PrintAttributeCondition
#>

[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
  [string] $ProjectId = 'fyi-7fa4a',
  [string] $ProjectNumber = '314903008502',
  [string] $HostingSite = 'fyi-7fa4a',
  [string] $GitHubRepository = 'hyperfocus/1907.fyi',
  [string] $GitHubRepositoryId = '1499321256',
  [string] $GitHubOwnerId = '969214',
  [string] $HostingServiceAccountId = 'firebase-hosting-deploy',
  [string] $FirestoreServiceAccountId = 'firebase-firestore-deploy',
  [string] $PoolId = 'github-actions',
  [string] $FirestorePoolId = 'github-actions-firestore',
  [string] $HostingProviderId = 'github',
  [string] $FirestoreProviderId = 'github-firestore',
  [string] $TrustedHostingWorkflowPath = '.github/workflows/firebase-hosting.yml',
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

function Get-WifCondition {
  param([Parameter(Mandatory = $true)][ValidateSet('hosting', 'firestore')][string] $Mode)

  $builder = Join-Path $PSScriptRoot 'wif-attribute-condition.mjs'
  if (-not (Test-Path -LiteralPath $builder)) {
    throw "Missing CEL builder: $builder"
  }
  $args = @('--print')
  if ($Mode -eq 'firestore') { $args += '--firestore' }
  $printed = & node $builder @args
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($printed)) {
    throw "Failed to build WIF attribute condition ($Mode) via scripts/wif-attribute-condition.mjs"
  }
  $condition = ($printed | Select-Object -Last 1).ToString().Trim()
  if ($condition -notmatch ' && ') {
    throw 'WIF attribute condition is missing && operators between CEL predicates'
  }
  return $condition
}

$hostingCondition = Get-WifCondition -Mode hosting
$firestoreCondition = Get-WifCondition -Mode firestore

if ($PrintAttributeCondition) {
  Write-Output 'HOSTING:'
  Write-Output $hostingCondition
  Write-Output 'FIRESTORE:'
  Write-Output $firestoreCondition
  return
}

Assert-Command gcloud
if (-not $SkipGitHubVariables) {
  Assert-Command gh
}

$hostingSaEmail = "$HostingServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$firestoreSaEmail = "$FirestoreServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$hostingPoolResource = "projects/$ProjectNumber/locations/global/workloadIdentityPools/$PoolId"
$firestorePoolResource = "projects/$ProjectNumber/locations/global/workloadIdentityPools/$FirestorePoolId"
$hostingProviderResource = "$hostingPoolResource/providers/$HostingProviderId"
$firestoreProviderResource = "$firestorePoolResource/providers/$FirestoreProviderId"
$hostingMember = "principalSet://iam.googleapis.com/$hostingPoolResource/attribute.repository_id/$GitHubRepositoryId"
$firestoreMember = "principalSet://iam.googleapis.com/$firestorePoolResource/attribute.repository_id/$GitHubRepositoryId"
$attributeMapping = 'google.subject=assertion.sub,attribute.actor=assertion.actor,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.repository_owner=assertion.repository_owner,attribute.repository_owner_id=assertion.repository_owner_id,attribute.ref=assertion.ref,attribute.event_name=assertion.event_name,attribute.workflow=assertion.workflow,attribute.workflow_ref=assertion.workflow_ref'

$hostingRoles = @(
  'roles/firebasehosting.admin',
  'roles/serviceusage.serviceUsageConsumer',
  'roles/firebase.viewer'
)

$firestoreRoles = @(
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

Write-Host 'Planned Firebase Hosting + Firestore WIF setup'
Write-Host "  Project:                 $ProjectId ($ProjectNumber)"
Write-Host "  Hosting site:            $HostingSite"
Write-Host "  Hosting SA:              $hostingSaEmail"
Write-Host "  Firestore SA:            $firestoreSaEmail"
Write-Host "  Hosting pool:            $hostingPoolResource"
Write-Host "  Firestore pool:          $firestorePoolResource"
Write-Host "  Hosting provider:        $hostingProviderResource"
Write-Host "  Firestore provider:      $firestoreProviderResource"
Write-Host "  Hosting condition:       $hostingCondition"
Write-Host "  Firestore condition:     $firestoreCondition"
Write-Host "  Hosting IAM:             $($hostingRoles -join ', ')"
Write-Host "  Firestore IAM:           $($firestoreRoles -join ', ')"
Write-Host ''
Write-Host 'Hosting and Firestore use separate WIF pools. Preview Hosting credentials cannot impersonate the Firestore deploy SA.'
Write-Host 'This does not deploy Hosting/Firestore, change DNS, or create a Firebase project.'
Write-Host ''

if (-not $PSCmdlet.ShouldProcess($ProjectId, 'Configure Firebase Hosting + Firestore WIF for GitHub Actions')) {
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

Write-Host 'Ensuring deploy service accounts...'
Ensure-ServiceAccount -Id $HostingServiceAccountId -Email $hostingSaEmail `
  -DisplayName 'Firebase Hosting GitHub deploy' `
  -Description 'Hosting preview + live deploys via WIF' `
  -Roles $hostingRoles
Ensure-ServiceAccount -Id $FirestoreServiceAccountId -Email $firestoreSaEmail `
  -DisplayName 'Firebase Firestore GitHub deploy' `
  -Description 'Production Firestore rules/indexes only via WIF (main branch)' `
  -Roles $firestoreRoles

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

Write-Host 'Ensuring Workload Identity Pools exist...'
Ensure-WorkloadIdentityPool -Id $PoolId -DisplayName 'GitHub Actions Hosting'
Ensure-WorkloadIdentityPool -Id $FirestorePoolId -DisplayName 'GitHub Actions Firestore'

function Ensure-OidcProvider {
  param(
    [string] $ProviderId,
    [string] $DisplayName,
    [string] $Condition,
    [string] $IdentityPoolId
  )
  $providerArgs = @(
    'iam', 'workload-identity-pools', 'providers', 'describe', $ProviderId,
    '--project', $ProjectId,
    '--location', 'global',
    '--workload-identity-pool', $IdentityPoolId
  )
  if (Test-GCloudResource $providerArgs) {
    Write-Host "  Provider $ProviderId exists in $IdentityPoolId; updating attribute mapping and condition..."
    Invoke-GCloud @(
      'iam', 'workload-identity-pools', 'providers', 'update-oidc', $ProviderId,
      '--project', $ProjectId,
      '--location', 'global',
      '--workload-identity-pool', $IdentityPoolId,
      '--display-name', $DisplayName,
      '--issuer-uri', 'https://token.actions.githubusercontent.com',
      '--attribute-mapping', $attributeMapping,
      '--attribute-condition', $Condition
    )
  }
  else {
    Invoke-GCloud @(
      'iam', 'workload-identity-pools', 'providers', 'create-oidc', $ProviderId,
      '--project', $ProjectId,
      '--location', 'global',
      '--workload-identity-pool', $IdentityPoolId,
      '--display-name', $DisplayName,
      '--issuer-uri', 'https://token.actions.githubusercontent.com',
      '--attribute-mapping', $attributeMapping,
      '--attribute-condition', $Condition
    )
  }
}

Write-Host 'Ensuring OIDC providers...'
Ensure-OidcProvider -ProviderId $HostingProviderId -DisplayName 'GitHub Hosting' -Condition $hostingCondition -IdentityPoolId $PoolId
Ensure-OidcProvider -ProviderId $FirestoreProviderId -DisplayName 'GitHub Firestore' -Condition $firestoreCondition -IdentityPoolId $FirestorePoolId

Write-Host 'Binding repository principals to deploy service accounts...'
Invoke-GCloud @(
  'iam', 'service-accounts', 'add-iam-policy-binding', $hostingSaEmail,
  '--project', $ProjectId,
  '--role', 'roles/iam.workloadIdentityUser',
  '--member', $hostingMember,
  '--quiet'
)
Invoke-GCloud @(
  'iam', 'service-accounts', 'add-iam-policy-binding', $firestoreSaEmail,
  '--project', $ProjectId,
  '--role', 'roles/iam.workloadIdentityUser',
  '--member', $firestoreMember,
  '--quiet'
)

if (-not $SkipGitHubVariables) {
  Write-Host "Setting GitHub Actions variables on $GitHubRepository..."
  & gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER --repo $GitHubRepository --body $hostingProviderResource
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set GCP_WORKLOAD_IDENTITY_PROVIDER' }
  & gh variable set FIREBASE_DEPLOY_SERVICE_ACCOUNT --repo $GitHubRepository --body $hostingSaEmail
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set FIREBASE_DEPLOY_SERVICE_ACCOUNT' }
  & gh variable set GCP_FIRESTORE_WORKLOAD_IDENTITY_PROVIDER --repo $GitHubRepository --body $firestoreProviderResource
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set GCP_FIRESTORE_WORKLOAD_IDENTITY_PROVIDER' }
  & gh variable set FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT --repo $GitHubRepository --body $firestoreSaEmail
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT' }
  & gh variable set FIREBASE_PROJECT_ID --repo $GitHubRepository --body $ProjectId
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set FIREBASE_PROJECT_ID' }
  & gh variable set FIREBASE_HOSTING_SITE --repo $GitHubRepository --body $HostingSite
  if ($LASTEXITCODE -ne 0) { throw 'Failed to set FIREBASE_HOSTING_SITE' }
}
else {
  Write-Host 'Skipped GitHub variable updates (-SkipGitHubVariables).'
  Write-Host "  GCP_WORKLOAD_IDENTITY_PROVIDER=$hostingProviderResource"
  Write-Host "  FIREBASE_DEPLOY_SERVICE_ACCOUNT=$hostingSaEmail"
  Write-Host "  GCP_FIRESTORE_WORKLOAD_IDENTITY_PROVIDER=$firestoreProviderResource"
  Write-Host "  FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT=$firestoreSaEmail"
}

Write-Host ''
Write-Host 'Setup complete. Apply only after explicit approval. Next steps remain manual.'
Write-Host "Hosting pool/provider:    $hostingProviderResource"
Write-Host "Firestore pool/provider:  $firestoreProviderResource"
