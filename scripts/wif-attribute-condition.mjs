/**
 * Canonical WIF attribute-condition CEL builders for Firebase deploy identities.
 * Kept in Node so Linux CI can regress them without PowerShell.
 * scripts/setup-firebase-hosting-wif.ps1 must emit the same strings.
 *
 * Hosting provider: preview PRs + live Hosting (firebase-hosting.yml only).
 * Firestore provider: main-branch production only (firestore + hosting workflows,
 * push/workflow_dispatch). Preview jobs never receive the Firestore provider.
 */

export const defaultWifIds = {
  repositoryId: '1499321256',
  ownerId: '969214',
  repository: 'hyperfocus/1907.fyi',
  workflowPath: '.github/workflows/firebase-hosting.yml',
  firestoreWorkflowPath: '.github/workflows/firebase-firestore.yml',
};

export function buildFirebaseHostingWifAttributeCondition({
  repositoryId = defaultWifIds.repositoryId,
  ownerId = defaultWifIds.ownerId,
  repository = defaultWifIds.repository,
  workflowPath = defaultWifIds.workflowPath,
} = {}) {
  const hostingPrefix = `${repository}/${workflowPath}@`;
  const eventClause =
    "(assertion.event_name=='pull_request' || (assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))";

  return [
    `assertion.repository_id=='${repositoryId}'`,
    `assertion.repository_owner_id=='${ownerId}'`,
    `assertion.workflow_ref.startsWith('${hostingPrefix}')`,
    eventClause,
  ].join(' && ');
}

/** Production Firestore deploys only — no pull_request / preview impersonation. */
export function buildFirebaseFirestoreWifAttributeCondition({
  repositoryId = defaultWifIds.repositoryId,
  ownerId = defaultWifIds.ownerId,
  repository = defaultWifIds.repository,
  workflowPath = defaultWifIds.workflowPath,
  firestoreWorkflowPath = defaultWifIds.firestoreWorkflowPath,
} = {}) {
  const hostingPrefix = `${repository}/${workflowPath}@`;
  const firestorePrefix = `${repository}/${firestoreWorkflowPath}@`;
  const workflowClause =
    `(assertion.workflow_ref.startsWith('${hostingPrefix}') || assertion.workflow_ref.startsWith('${firestorePrefix}'))`;
  const eventClause =
    "((assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))";

  return [
    `assertion.repository_id=='${repositoryId}'`,
    `assertion.repository_owner_id=='${ownerId}'`,
    workflowClause,
    eventClause,
  ].join(' && ');
}

if (process.argv.includes('--print')) {
  const mode = process.argv.includes('--firestore') ? 'firestore' : 'hosting';
  const value =
    mode === 'firestore'
      ? buildFirebaseFirestoreWifAttributeCondition()
      : buildFirebaseHostingWifAttributeCondition();
  process.stdout.write(`${value}\n`);
}
