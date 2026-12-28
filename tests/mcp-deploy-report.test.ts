import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyMcpDeploy } from '../scripts/mcp-deploy-report.mjs';

const workflow = readFileSync(path.join(import.meta.dirname, '..', '.github', 'workflows', 'firebase-mcp.yml'), 'utf8').replace(
  /\r\n/g,
  '\n',
);

describe('MCP production deploy reporting', () => {
  it('treats a completed update as both Cloud Run deploys finishing', () => {
    expect(classifyMcpDeploy({ deployResult: 'success', deployed: 'true' })).toMatchObject({ status: 'completed' });
  });

  it('does not treat a successful deploy job as a production update when the deployed output is empty', () => {
    // A superseded release skips the Cloud Run step inside the deploy lock and still leaves the job successful.
    expect(classifyMcpDeploy({ deployResult: 'success', deployed: '' })).toMatchObject({ status: 'skipped' });
    expect(classifyMcpDeploy({ deployResult: 'skipped', deployed: '' })).toMatchObject({ status: 'skipped' });
  });

  it('reports a failed or cancelled deploy as failed or potentially partial', () => {
    expect(classifyMcpDeploy({ deployResult: 'failure', deployed: '' })).toMatchObject({ status: 'failed-or-partial' });
    expect(classifyMcpDeploy({ deployResult: 'cancelled', deployed: '' })).toMatchObject({ status: 'failed-or-partial' });
    expect(classifyMcpDeploy({ deployResult: 'failure', deployed: 'true' })).toMatchObject({ status: 'failed-or-partial' });
  });

  it('sets deployed=true only after both Cloud Run services deploy, and reports from that output', () => {
    const deploy = workflow.slice(workflow.indexOf('\n  deploy:\n'), workflow.indexOf('\n  report:\n'));
    const report = workflow.slice(workflow.indexOf('\n  report:\n'));
    const auth = deploy.indexOf('gcloud run deploy mcp-auth');
    const resource = deploy.indexOf('gcloud run deploy mcp \\\n');
    const marker = deploy.indexOf('echo "deployed=true" >> "${GITHUB_OUTPUT}"');
    expect(deploy).toContain('deployed: ${{ steps.deploy.outputs.deployed }}');
    expect(deploy).toContain('id: deploy');
    expect(auth).toBeGreaterThan(0);
    expect(resource).toBeGreaterThan(auth);
    expect(marker).toBeGreaterThan(resource);
    expect(report).toContain('MCP_DEPLOYED: ${{ needs.deploy.outputs.deployed }}');
    expect(report).toContain('node scripts/mcp-deploy-report.mjs');
    expect(report).not.toContain('needs.deploy.result }}" = "success"');
  });

  it('warns in GitHub Actions when a successful workflow skipped the Cloud Run update', () => {
    const report = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'mcp-deploy-report.mjs'), 'utf8');
    expect(report).toContain('::warning title=MCP Cloud Run not updated::');
    expect(report).toContain('Confirm GET /health on mcp and mcp-auth before treating ChatGPT as running this commit.');
  });
});
