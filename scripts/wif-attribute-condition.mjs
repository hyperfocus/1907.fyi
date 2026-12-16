/**
 * Canonical WIF attribute-condition CEL for Firebase Hosting deploys.
 * Kept in Node so Linux CI can regress it without PowerShell.
 * scripts/setup-firebase-hosting-wif.ps1 must emit the same string.
 */

export const defaultWifIds = {
  repositoryId: '1499321256',
  ownerId: '969214',
  repository: 'hyperfocus/1907.fyi',
  workflowPath: '.github/workflows/firebase-hosting.yml',
};

export function buildFirebaseHostingWifAttributeCondition({
  repositoryId = defaultWifIds.repositoryId,
  ownerId = defaultWifIds.ownerId,
  repository = defaultWifIds.repository,
  workflowPath = defaultWifIds.workflowPath,
} = {}) {
  const workflowRefPrefix = `${repository}/${workflowPath}@`;
  const eventClause =
    "(assertion.event_name=='pull_request' || (assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))";

  // CEL requires && between top-level predicates. Do not join with bare spaces.
  return [
    `assertion.repository_id=='${repositoryId}'`,
    `assertion.repository_owner_id=='${ownerId}'`,
    `assertion.workflow_ref.startsWith('${workflowRefPrefix}')`,
    eventClause,
  ].join(' && ');
}

if (process.argv.includes('--print')) {
  process.stdout.write(`${buildFirebaseHostingWifAttributeCondition()}\n`);
}
