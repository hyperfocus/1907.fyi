#!/usr/bin/env node
/**
 * Classifies a Firebase MCP workflow run for production reporting.
 *
 * The deploy job can finish successfully without updating Cloud Run: a superseded
 * release skips every mutation step inside the deploy lock. Job success is therefore
 * not evidence that production changed. The deploy job sets deployed=true only after
 * both mcp-auth and mcp finish deploying.
 */

import { pathToFileURL } from 'node:url';

/**
 * @param {{ deployResult?: string, deployed?: string }} input
 * @returns {{ status: 'completed' | 'skipped' | 'failed-or-partial', message: string }}
 */
export function classifyMcpDeploy({ deployResult = '', deployed = '' } = {}) {
  if (deployed === 'true' && deployResult === 'success') {
    return {
      status: 'completed',
      message: 'Production MCP Cloud Run update completed for mcp-auth and mcp.',
    };
  }
  if (deployResult === 'failure' || deployResult === 'cancelled' || deployed === 'true') {
    return {
      status: 'failed-or-partial',
      message:
        'Production MCP Cloud Run deploy failed or may be partial. mcp-auth and mcp deploy sequentially, so one service may already have a new revision.',
    };
  }
  return {
    status: 'skipped',
    message:
      'Production MCP Cloud Run deploy was skipped. A successful Hosting release or a successful MCP deploy job does not by itself update the ChatGPT connector.',
  };
}

function main() {
  const verdict = classifyMcpDeploy({
    deployResult: (process.env.MCP_DEPLOY_RESULT || '').trim(),
    deployed: (process.env.MCP_DEPLOYED || '').trim(),
  });
  console.log(`MCP deploy status: ${verdict.status}`);
  console.log(verdict.message);
  if (verdict.status === 'skipped') {
    console.log('A push to main deploys MCP only when MCP_DEPLOY_ENABLED is true. Otherwise dispatch Firebase MCP on main.');
    console.log('A superseded release can also skip Cloud Run inside the deploy lock while the deploy job still succeeds.');
    console.log(`::warning title=MCP Cloud Run not updated::${verdict.message} Confirm GET /health on mcp and mcp-auth before treating ChatGPT as running this commit.`);
  }
  if (verdict.status === 'failed-or-partial') {
    console.log(`::error title=MCP Cloud Run deploy incomplete::${verdict.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
