/**
 * Canonical WIF attribute-condition CEL builders for Firebase deploy identities.
 * Kept in Node so Linux CI can regress them without PowerShell.
 * scripts/setup-firebase-hosting-wif.ps1 and scripts/setup-notifications-wif.ps1
 * must emit the same strings.
 *
 * Hosting provider (pool github-actions): preview PRs + live Hosting
 * (firebase-hosting.yml only).
 * Firestore provider (pool github-actions-firestore): main-branch production only
 * via firebase-hosting.yml (push/workflow_dispatch) or manual firebase-firestore.yml
 * (workflow_dispatch). Preview jobs never receive the Firestore provider.
 * Notifications provider (pool github-actions-notifications): main-branch only via
 * firebase-notifications.yml (push or workflow_dispatch). No pull_request.
 */

export const defaultWifIds = {
  repositoryId: '1499321256',
  ownerId: '969214',
  repository: 'hyperfocus/1907.fyi',
  workflowPath: '.github/workflows/firebase-hosting.yml',
  firestoreWorkflowPath: '.github/workflows/firebase-firestore.yml',
  notificationsWorkflowPath: '.github/workflows/firebase-notifications.yml',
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

/** Production notification deploys only — no pull_request / preview impersonation. */
export function buildFirebaseNotificationsWifAttributeCondition({
  repositoryId = defaultWifIds.repositoryId,
  ownerId = defaultWifIds.ownerId,
  repository = defaultWifIds.repository,
  notificationsWorkflowPath = defaultWifIds.notificationsWorkflowPath,
} = {}) {
  const notificationsPrefix = `${repository}/${notificationsWorkflowPath}@`;
  const eventClause =
    "((assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))";

  return [
    `assertion.repository_id=='${repositoryId}'`,
    `assertion.repository_owner_id=='${ownerId}'`,
    `assertion.workflow_ref.startsWith('${notificationsPrefix}')`,
    eventClause,
  ].join(' && ');
}

if (process.argv.includes('--print')) {
  const mode = process.argv.includes('--notifications')
    ? 'notifications'
    : process.argv.includes('--firestore')
      ? 'firestore'
      : 'hosting';
  const value =
    mode === 'notifications'
      ? buildFirebaseNotificationsWifAttributeCondition()
      : mode === 'firestore'
        ? buildFirebaseFirestoreWifAttributeCondition()
        : buildFirebaseHostingWifAttributeCondition();
  process.stdout.write(`${value}\n`);
}
