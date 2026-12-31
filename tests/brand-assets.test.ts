import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { contrastRatio, palette } from '../src/lib/brand';
import { generateIcons } from '../scripts/generate-icons.mjs';
import {
  buildFirebaseFirestoreWifAttributeCondition,
  buildFirebaseHostingWifAttributeCondition,
  buildFirebaseNotificationsWifAttributeCondition,
  defaultWifIds,
} from '../scripts/wif-attribute-condition.mjs';

const root = path.resolve(import.meta.dirname, '..');
const publicDir = path.join(root, 'public');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function svgColors(file: string): string[] {
  const svg = readFileSync(file, 'utf8');
  return [...new Set([...svg.matchAll(/#([0-9A-Fa-f]{6})/g)].map((match) => `#${match[1].toUpperCase()}`))];
}

describe('approved brand files', () => {
  it('keeps the extracted concept-board moose outline mask', () => {
    for (const name of ['moose-outline-mask.png', 'moose-outline.png', 'moose-outline-fog.png']) {
      expect(existsSync(path.join(publicDir, 'brand', name)), name).toBe(true);
    }
    const mark = readFileSync(path.join(root, 'src', 'components', 'MooseMark.astro'), 'utf8');
    expect(mark).toContain('/brand/moose-outline-mask.png');
    expect(mark).toContain('bg-current');
  });

  it('keeps the supplied pine-and-river logos', () => {
    for (const name of ['logo-light.svg', 'logo-dark.svg', 'logo-navy.svg']) {
      const svg = readFileSync(path.join(publicDir, 'brand', name), 'utf8');
      expect(svg).toContain('M25 9 L8 38 H18 L4 57 H46 L32 38 H42 Z');
      expect(svg).toContain('Your Lodge. Your Membership.');
    }
    expect(readFileSync(path.join(publicDir, 'brand', 'logo-navy.svg'), 'utf8')).toContain('#16324F');
    expect(readFileSync(path.join(publicDir, 'brand', 'logo-light.svg'), 'utf8')).toContain('#3F6B57');
    expect(readFileSync(path.join(publicDir, 'brand', 'logo-dark.svg'), 'utf8')).toContain('#8DB39A');
  });

  it('uses logo-dark on the navy header and footer chrome', () => {
    const wordmark = readFileSync(path.join(root, 'src', 'components', 'Wordmark.astro'), 'utf8');
    const header = readFileSync(path.join(root, 'src', 'components', 'Header.astro'), 'utf8');
    const footer = readFileSync(path.join(root, 'src', 'components', 'Footer.astro'), 'utf8');
    expect(wordmark).toContain('/brand/logo-dark.svg');
    expect(header).toContain('bg-navy-900');
    expect(footer).toContain('bg-navy-950');

    const darkColors = svgColors(path.join(publicDir, 'brand', 'logo-dark.svg')).filter(
      (color) => color !== '#F8F6F1' && color !== '#F1ECE3',
    );
    for (const color of darkColors) {
      expect(contrastRatio(color, palette.deepNavy), `${color} on header navy`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(color, palette.footer), `${color} on footer navy`).toBeGreaterThanOrEqual(3);
    }

    const lightColors = svgColors(path.join(publicDir, 'brand', 'logo-light.svg')).filter(
      (color) => color !== '#FFFFFF' && color !== '#F8F6F1',
    );
    for (const color of lightColors) {
      expect(contrastRatio(color, palette.coastalSand), `${color} on sand`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(color, palette.deepNavy), `${color} must stay off navy chrome`).toBeLessThan(3);
    }
  });

  it('does not publish the developer asset note or a nested public copy', () => {
    expect(existsSync(path.join(publicDir, 'README.md'))).toBe(false);
    expect(existsSync(path.join(publicDir, 'public'))).toBe(false);
    const markdown = readdirSync(publicDir).filter((name) => name.endsWith('.md'));
    expect(markdown).toEqual([]);
  });
});

describe('derived images', () => {
  it('uses the expected pixel sizes for tracked production assets', async () => {
    const sizes: Record<string, [number, number]> = {
      'og.png': [1200, 630],
      'favicon-32x32.png': [32, 32],
      'favicon-16x16.png': [16, 16],
      'favicon-48x48.png': [48, 48],
      'apple-touch-icon.png': [180, 180],
      'icons/icon-192.png': [192, 192],
      'icons/icon-512.png': [512, 512],
      'icons/icon-maskable-512.png': [512, 512],
      'icons/notification-badge-96.png': [96, 96],
    };
    for (const [file, [width, height]] of Object.entries(sizes)) {
      const metadata = await sharp(path.join(publicDir, file)).metadata();
      expect(metadata.width, file).toBe(width);
      expect(metadata.height, file).toBe(height);
    }
    expect(existsSync(path.join(publicDir, 'icons', 'apple-touch-icon.png'))).toBe(false);
  });

  it('keeps the notification badge a white silhouette that survives Android’s white overlay', async () => {
    const { data, info } = await sharp(path.join(publicDir, 'icons', 'notification-badge-96.png'))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const alpha = (x: number, y: number) => data[(y * info.width + x) * 4 + 3];
    let solid = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] === 0) continue;
      expect([data[index], data[index + 1], data[index + 2]]).toEqual([255, 255, 255]);
      if (data[index + 3] === 255) solid += 1;
    }
    for (const x of [0, info.width - 1]) {
      for (let y = 0; y < info.height; y += 1) expect(alpha(x, y)).toBe(0);
    }
    const coverage = solid / (info.width * info.height);
    expect(coverage).toBeGreaterThan(0.1);
    expect(coverage).toBeLessThan(0.6);
  });

  it('regenerates derived assets identically in a temporary directory', async () => {
    const firstDir = mkdtempSync(path.join(tmpdir(), '1907-icons-a-'));
    const secondDir = mkdtempSync(path.join(tmpdir(), '1907-icons-b-'));
    tempDirs.push(firstDir, secondDir);

    const first = await generateIcons(firstDir);
    const second = await generateIcons(secondDir);

    for (const file of first.files) {
      expect(sha256(path.join(secondDir, file)), file).toBe(sha256(path.join(firstDir, file)));
      const metadata = await sharp(path.join(firstDir, file)).metadata();
      if (file === 'og.png') {
        expect(metadata.width).toBe(1200);
        expect(metadata.height).toBe(630);
      }
    }
    expect(existsSync(path.join(firstDir, 'icons', 'apple-touch-icon.png'))).toBe(false);
    expect(second.files).toEqual(first.files);
  });
});

describe('layout references', () => {
  const layout = readFileSync(path.join(root, 'src', 'layouts', 'BaseLayout.astro'), 'utf8');
  const wordmark = readFileSync(path.join(root, 'src', 'components', 'Wordmark.astro'), 'utf8');
  const css = readFileSync(path.join(root, 'src', 'styles', 'global.css'), 'utf8');

  it('points at the supplied icons and the dark logo', () => {
    expect(layout).toContain('href="/favicon.svg"');
    expect(layout).toContain('href="/favicon.ico"');
    expect(layout).toContain('href="/apple-touch-icon.png"');
    expect(layout).not.toContain('/icons/apple-touch-icon.png');
    expect(wordmark).toContain('/brand/logo-dark.svg');
    expect(existsSync(path.join(root, 'src', 'assets'))).toBe(false);
  });

  it('uses Source Sans 3 without Source Serif 4', () => {
    expect(css).toContain('@fontsource/source-sans-3');
    expect(css).toContain('--font-sans: "Source Sans 3"');
    expect(css).not.toContain('source-serif-4');
    expect(css).not.toContain('Source Serif 4');
    expect(css).not.toContain('--font-serif');
  });
});

describe('firebase hosting prep', () => {
  it('names project and site fyi-7fa4a and uses hardened WIF plus the Firebase CLI', () => {
    const firebaserc = JSON.parse(readFileSync(path.join(root, '.firebaserc'), 'utf8')) as {
      projects: { default: string };
    };
    const firebaseJson = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8')) as {
      hosting: { site: string; ignore: string[]; headers: Array<{ headers: Array<{ key: string; value: string }> }> };
    };
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'firebase-hosting.yml'), 'utf8');
    const verify = readFileSync(path.join(root, '.github', 'workflows', 'verify.yml'), 'utf8');
    const ci = readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    const deployment = readFileSync(path.join(root, 'docs', 'DEPLOYMENT.md'), 'utf8');
    const setup = readFileSync(path.join(root, 'scripts', 'setup-firebase-hosting-wif.ps1'), 'utf8');
    const csp = firebaseJson.hosting.headers.flatMap((rule) => rule.headers).find((header) => header.key === 'Content-Security-Policy')?.value;

    expect(firebaserc.projects.default).toBe('fyi-7fa4a');
    expect(firebaseJson.hosting.site).toBe('fyi-7fa4a');
    expect(firebaseJson.hosting.ignore).toContain('**/gha-creds-*.json');
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp?.replaceAll("'wasm-unsafe-eval'", '')).not.toMatch(/\bunsafe-eval\b/);
    expect(workflow).toContain('google-github-actions/auth@v3');
    expect(workflow).not.toMatch(/^\s*token_lifetime\s*:/m);
    expect(workflow).toContain('permissions: {}');
    expect(workflow).toContain('FIREBASE_TOOLS_VERSION: 14.12.0');
    expect(workflow).toContain('hosting:channel:deploy');
    expect(workflow).toContain('firebase deploy');
    expect(workflow).toContain('--only hosting');
    expect(workflow).toContain('uses: ./.github/workflows/deploy-firestore.yml');
    expect(workflow).toContain('FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT');
    expect(workflow).toContain('GCP_FIRESTORE_WORKLOAD_IDENTITY_PROVIDER');
    expect(workflow).not.toContain('--site "');
    expect(workflow).toContain('workflow_dispatch');
    expect(workflow).toContain('firebase-hosting-live');
    expect(workflow).toContain('cancel-in-progress: false');
    expect(workflow).toContain('head.repo.full_name == github.repository');
    expect(workflow).toContain('uses: ./.github/workflows/verify.yml');
    expect(ci).toContain('uses: ./.github/workflows/verify.yml');
    expect(verify).toContain('npm run test:links');
    expect(workflow).not.toContain('FIREBASE_SERVICE_ACCOUNT');
    expect(workflow).not.toContain('firebaseServiceAccount');
    const firestoreWorkflow = readFileSync(
      path.join(root, '.github', 'workflows', 'firebase-firestore.yml'),
      'utf8',
    );
    const deployFirestore = readFileSync(
      path.join(root, '.github', 'workflows', 'deploy-firestore.yml'),
      'utf8',
    );
    expect(firestoreWorkflow).toContain('uses: ./.github/workflows/deploy-firestore.yml');
    expect(firestoreWorkflow).toContain('workflow_dispatch');
    expect(firestoreWorkflow).not.toMatch(/^\s*pull_request\s*:/m);
    expect(firestoreWorkflow).not.toMatch(/^\s*push\s*:/m);
    expect(deployFirestore).toContain('--only firestore');
    expect(deployFirestore).toContain('firebase-firestore-live');
    expect(deployment).toContain('314903008502');
    expect(deployment).toContain('1499321256');
    expect(deployment).toContain('trust boundary');
    expect(deployment).toContain('setup-firebase-hosting-wif.ps1');
    expect(deployment).toContain('roles/firebaserules.admin');
    expect(deployment).toContain('roles/datastore.indexAdmin');
    expect(deployment).toContain('FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT');
    expect(deployment).toContain('github-actions-firestore');
    expect(setup).toContain('1499321256');
    expect(setup).toContain('969214');
    expect(setup).toContain('wif-attribute-condition.mjs');
    expect(setup).toContain('firebase-firestore-deploy');
    expect(setup).toContain('github-firestore');
    expect(setup).toContain('github-actions-firestore');
    expect(setup).toContain('roles/firebaserules.admin');
    expect(setup).toContain('roles/datastore.indexAdmin');
    expect(setup).toContain('attribute.workflow_ref');
    expect(setup).toContain('roles/iam.workloadIdentityUser');
    expect(setup).toContain('SupportsShouldProcess');
    expect(deployment).not.toMatch(/Preview channels need the Blaze plan/i);
    expect(deployment).toContain('workflow_ref.startsWith');
  });

  it('builds separate Hosting and Firestore WIF attribute conditions', () => {
    const hosting = buildFirebaseHostingWifAttributeCondition();
    const firestore = buildFirebaseFirestoreWifAttributeCondition();
    const hostingExpected =
      `assertion.repository_id=='${defaultWifIds.repositoryId}' && ` +
      `assertion.repository_owner_id=='${defaultWifIds.ownerId}' && ` +
      `assertion.workflow_ref.startsWith('${defaultWifIds.repository}/${defaultWifIds.workflowPath}@') && ` +
      "(assertion.event_name=='pull_request' || (assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))";
    const firestoreExpected =
      `assertion.repository_id=='${defaultWifIds.repositoryId}' && ` +
      `assertion.repository_owner_id=='${defaultWifIds.ownerId}' && ` +
      `(assertion.workflow_ref.startsWith('${defaultWifIds.repository}/${defaultWifIds.workflowPath}@') || ` +
      `assertion.workflow_ref.startsWith('${defaultWifIds.repository}/${defaultWifIds.firestoreWorkflowPath}@')) && ` +
      "((assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))";

    expect(hosting).toBe(hostingExpected);
    expect(firestore).toBe(firestoreExpected);
    expect(hosting).toContain("assertion.event_name=='pull_request'");
    expect(firestore).not.toContain("assertion.event_name=='pull_request'");
    expect(firestore).toContain('firebase-firestore.yml');

    const setup = readFileSync(path.join(root, 'scripts', 'setup-firebase-hosting-wif.ps1'), 'utf8');
    expect(setup).toContain('wif-attribute-condition.mjs');
    expect(setup).toContain('missing && operators');
  });

  it('builds a main-only notifications WIF attribute condition', () => {
    const notifications = buildFirebaseNotificationsWifAttributeCondition();
    const expected =
      `assertion.repository_id=='${defaultWifIds.repositoryId}' && ` +
      `assertion.repository_owner_id=='${defaultWifIds.ownerId}' && ` +
      `assertion.workflow_ref.startsWith('${defaultWifIds.repository}/${defaultWifIds.notificationsWorkflowPath}@') && ` +
      "((assertion.event_name=='push' && assertion.ref=='refs/heads/main') || (assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main'))";

    expect(notifications).toBe(expected);
    expect(notifications).not.toContain("assertion.event_name=='pull_request'");
    expect(notifications).toContain('firebase-notifications.yml');
    expect(notifications).not.toContain('firebase-hosting.yml');

    const setup = readFileSync(path.join(root, 'scripts', 'setup-notifications-wif.ps1'), 'utf8');
    expect(setup).toContain('wif-attribute-condition.mjs');
    expect(setup).toContain('--notifications');
    expect(setup).toContain('github-actions-notifications');
    expect(setup).toContain('notifications-runtime');
    expect(setup).toContain('notifications-deploy');
    expect(setup).toContain('notifications-scheduler');
    expect(setup).toContain('roles/datastore.user');
    expect(setup).toContain('roles/firebasecloudmessaging.admin');
    expect(setup).toContain('roles/run.invoker');
    expect(setup).toContain('SupportsShouldProcess');
    expect(setup).toContain('missing && operators');
    expect(setup).toContain('must not allow pull_request');
    expect(setup).toMatch(/\$Region\s*=\s*'us-central1'/);
    expect(setup).toContain('PUBLIC_FIREBASE_VAPID_KEY');

    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'firebase-notifications.yml'), 'utf8');
    expect(workflow).toContain('workflow_dispatch');
    expect(workflow).not.toMatch(/^\s*pull_request\s*:/m);
    expect(workflow).toContain("NOTIFICATIONS_PRODUCTION_DEPLOY == 'true'");
    expect(workflow).toContain("NOTIFICATIONS_DEPLOY_ENABLED == 'true'");
    expect(workflow).toContain('NOTIFICATIONS_REGION: us-central1');
    expect(workflow).toContain('us-central1-docker.pkg.dev/fyi-7fa4a/notifications/processor');
    expect(workflow).not.toContain('us-east1');
    expect(workflow).toContain('npm ci && npm test');
    expect(workflow).toContain('--no-allow-unauthenticated');
    expect(workflow).toContain('NOTIFICATIONS_API_SERVICE: notifications-api');
    expect(workflow).toContain('NOTIFICATIONS_HTTP_MODE=processor');
    expect(workflow).toContain('--min-instances 0');
    expect(workflow).toContain('--max-instances 2');
    expect(workflow).toContain('--cpu-throttling');
    expect(workflow).toContain('firebase-notifications-live');
    expect(workflow).toContain('deployed=true');
    expect(workflow).toContain('scripts/notifications-deploy-report.mjs');
    expect(workflow).toContain('NOTIFICATIONS_BUILD_SHA');

    const verify = readFileSync(path.join(root, '.github', 'workflows', 'verify.yml'), 'utf8');
    expect(verify).toContain('services/notifications');
    expect(verify).toContain('npm ci && npm test');
    expect(verify).toContain('firebase_vapid_key');
    expect(verify).toContain('PUBLIC_FIREBASE_VAPID_KEY');
    expect(verify).toContain('Never export or require a private Web Push key');

    expect(verify).toContain('PUBLIC_ORGANIZATION_OPERATIONS: ${{ inputs.organization_operations }}');

    const ci = readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('vars.PUBLIC_FIREBASE_VAPID_KEY');
    expect(ci).toContain('organization_operations: ${{ vars.PUBLIC_ORGANIZATION_OPERATIONS }}');

    const hosting = readFileSync(path.join(root, '.github', 'workflows', 'firebase-hosting.yml'), 'utf8');
    expect(hosting).toContain('vars.PUBLIC_FIREBASE_VAPID_KEY');
    expect(hosting).toContain('organization_operations: ${{ vars.PUBLIC_ORGANIZATION_OPERATIONS }}');

    const cloudRun = readFileSync(path.join(root, 'services', 'notifications', 'cloudrun.yaml'), 'utf8');
    expect(cloudRun).toContain('minScale: "0"');
    expect(cloudRun).toContain('maxScale: "2"');
    expect(cloudRun).toContain('cpu: "1"');
    expect(cloudRun).toContain('memory: 512Mi');
    expect(cloudRun).toContain('timeoutSeconds: 60');
    expect(cloudRun).toContain('containerConcurrency: 4');
    expect(cloudRun).toContain('cpu-throttling: "true"');
    expect(cloudRun).toContain('us-central1-docker.pkg.dev/fyi-7fa4a/notifications/processor');
    expect(cloudRun).toContain('value: us-central1');
    expect(cloudRun).not.toContain('us-east1');
  });

  it('keeps the MCP deploy gated, default-off and out of IAM', () => {
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'firebase-mcp.yml'), 'utf8');
    expect(workflow).not.toMatch(/^\s*pull_request\s*:/m);
    expect(workflow).toContain("vars.MCP_PRODUCTION_DEPLOY == 'true'");
    expect(workflow).toContain("vars.MCP_DEPLOY_ENABLED == 'true'");
    expect(workflow).toContain('MCP_BUILD_SHA=${GITHUB_SHA}');
    expect(workflow).toContain('deployed: ${{ steps.deploy.outputs.deployed }}');
    expect(workflow).toContain('node scripts/mcp-deploy-report.mjs');
    expect(workflow).not.toContain('needs.deploy.result }}" = "success"');
    expect(workflow).toContain('queue: max');
    expect(workflow).toContain('cancel-in-progress: false');
    expect(workflow.match(/release-freshness\.mjs/g)?.length).toBe(2);
    expect(workflow).toContain('KILL="true"');
    expect(workflow).toContain('WRITES="false"');
    expect(workflow).not.toMatch(/allow-unauthenticated|add-iam-policy-binding|set-iam-policy/);
    expect(workflow).not.toMatch(/firebase deploy|firestore\.rules/);

    for (const name of ['cloudrun.mcp-auth.yaml', 'cloudrun.mcp.yaml']) {
      const service = readFileSync(path.join(root, 'services', 'mcp', name), 'utf8');
      expect(service).toContain('minScale: "0"');
      expect(service).toContain('maxScale: "2"');
      expect(service).toMatch(/name: MCP_KILL_SWITCH\s+value: "true"/);
    }

    const hosting = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8'));
    const csp = hosting.hosting.headers[0].headers.find((header: { key: string }) => header.key === 'Content-Security-Policy').value;
    expect(csp).toContain('https://mcp-auth-314903008502.us-central1.run.app');
    expect(workflow).toContain('MCP_ISSUER: https://mcp-auth-314903008502.us-central1.run.app');
  });
});
