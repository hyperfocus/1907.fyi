import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { contrastRatio, palette } from '../src/lib/brand';

const root = path.resolve(import.meta.dirname, '..');
const publicDir = path.join(root, 'public');

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function svgColors(file: string): string[] {
  const svg = readFileSync(file, 'utf8');
  return [...new Set([...svg.matchAll(/#([0-9A-Fa-f]{6})/g)].map((match) => `#${match[1].toUpperCase()}`))];
}

describe('approved brand files', () => {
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
  const derived = [
    'og.png',
    'favicon-32x32.png',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-maskable-512.png',
  ] as const;

  it('uses the expected pixel sizes', async () => {
    const sizes: Record<string, [number, number]> = {
      'og.png': [1200, 630],
      'favicon-32x32.png': [32, 32],
      'favicon-16x16.png': [16, 16],
      'favicon-48x48.png': [48, 48],
      'apple-touch-icon.png': [180, 180],
      'icons/icon-192.png': [192, 192],
      'icons/icon-512.png': [512, 512],
      'icons/icon-maskable-512.png': [512, 512],
    };
    for (const [file, [width, height]] of Object.entries(sizes)) {
      const metadata = await sharp(path.join(publicDir, file)).metadata();
      expect(metadata.width, file).toBe(width);
      expect(metadata.height, file).toBe(height);
    }
    expect(existsSync(path.join(publicDir, 'icons', 'apple-touch-icon.png'))).toBe(false);
  });

  it('regenerates derived assets identically from the approved sources', () => {
    const before = Object.fromEntries(derived.map((file) => [file, sha256(path.join(publicDir, file))]));
    execFileSync(process.execPath, [path.join(root, 'scripts', 'generate-icons.mjs')], {
      cwd: root,
      stdio: 'pipe',
    });
    for (const file of derived) {
      expect(sha256(path.join(publicDir, file)), file).toBe(before[file]);
    }
  });
});

describe('layout references', () => {
  const layout = readFileSync(path.join(root, 'src', 'layouts', 'BaseLayout.astro'), 'utf8');
  const wordmark = readFileSync(path.join(root, 'src', 'components', 'Wordmark.astro'), 'utf8');

  it('points at the supplied icons and the dark logo', () => {
    expect(layout).toContain('href="/favicon.svg"');
    expect(layout).toContain('href="/favicon.ico"');
    expect(layout).toContain('href="/apple-touch-icon.png"');
    expect(layout).not.toContain('/icons/apple-touch-icon.png');
    expect(wordmark).toContain('/brand/logo-dark.svg');
    expect(existsSync(path.join(root, 'src', 'assets'))).toBe(false);
    expect(existsSync(path.join(root, 'src', 'assets', 'brand', 'wordmark.svg'))).toBe(false);
    expect(existsSync(path.join(root, 'src', 'assets', 'og.svg'))).toBe(false);
  });
});

describe('firebase hosting prep', () => {
  it('names project and site fyi-7fa4a and uses WIF plus the Firebase CLI', () => {
    const firebaserc = JSON.parse(readFileSync(path.join(root, '.firebaserc'), 'utf8')) as {
      projects: { default: string };
    };
    const firebaseJson = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8')) as {
      hosting: { site: string; ignore: string[] };
    };
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'firebase-hosting.yml'), 'utf8');
    const deployment = readFileSync(path.join(root, 'docs', 'DEPLOYMENT.md'), 'utf8');
    const setup = readFileSync(path.join(root, 'scripts', 'setup-firebase-hosting-wif.ps1'), 'utf8');

    expect(firebaserc.projects.default).toBe('fyi-7fa4a');
    expect(firebaseJson.hosting.site).toBe('fyi-7fa4a');
    expect(firebaseJson.hosting.ignore).toContain('**/gha-creds-*.json');
    expect(workflow).toContain('google-github-actions/auth@v3');
    expect(workflow).toContain('token_lifetime: 1800s');
    expect(workflow).toContain('permissions: {}');
    expect(workflow).toContain('firebase-tools@');
    expect(workflow).toContain('hosting:channel:deploy');
    expect(workflow).toContain('firebase deploy');
    expect(workflow).toContain('--only hosting');
    expect(workflow).toContain('workflow_dispatch');
    expect(workflow).toContain('firebase-hosting-live');
    expect(workflow).toContain('cancel-in-progress: false');
    expect(workflow).toContain('head.repo.full_name == github.repository');
    expect(workflow).toContain('GCP_WORKLOAD_IDENTITY_PROVIDER');
    expect(workflow).toContain('FIREBASE_DEPLOY_SERVICE_ACCOUNT');
    expect(workflow).toContain('FIREBASE_PROJECT_ID: fyi-7fa4a');
    expect(workflow).toContain('FIREBASE_HOSTING_SITE: fyi-7fa4a');
    expect(workflow).not.toContain('FIREBASE_SERVICE_ACCOUNT');
    expect(workflow).not.toContain('firebaseServiceAccount');
    expect(workflow).not.toContain('FirebaseExtended/action-hosting-deploy');
    expect(deployment).toContain('314903008502');
    expect(deployment).toContain('Workload Identity Federation');
    expect(deployment).toContain('setup-firebase-hosting-wif.ps1');
    expect(deployment).toContain('pwsh -File scripts/setup-firebase-hosting-wif.ps1 -WhatIf');
    expect(deployment).not.toContain('Download its JSON key');
    expect(setup).toContain('fyi-7fa4a');
    expect(setup).toContain('314903008502');
    expect(setup).toContain('hyperfocus/1907.fyi');
    expect(setup).toContain('roles/firebasehosting.admin');
    expect(setup).toContain('roles/iam.workloadIdentityUser');
    expect(setup).toContain('SupportsShouldProcess');
    expect(setup).toContain('Project number mismatch');
  });
});
