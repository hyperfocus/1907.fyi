import { describe, expect, it } from 'vitest';
import { healthPayload } from './health.js';

describe('healthPayload', () => {
  it('returns a commit SHA and Cloud Run revision without other environment values', () => {
    expect(
      healthPayload({
        MCP_BUILD_SHA: 'a5e2571dcfe2b32f21307ddd4dc906898d049f1b',
        K_REVISION: 'mcp-00006-abc',
        MCP_FIREBASE_API_KEY: 'should-not-appear',
      }),
    ).toEqual({
      ok: true,
      commit: 'a5e2571dcfe2b32f21307ddd4dc906898d049f1b',
      revision: 'mcp-00006-abc',
    });
  });

  it('drops a commit value that is not a git SHA', () => {
    expect(healthPayload({ MCP_BUILD_SHA: 'not a sha', K_REVISION: '' })).toEqual({
      ok: true,
      commit: null,
      revision: null,
    });
  });
});
