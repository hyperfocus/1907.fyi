import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { canonicalJson, verifyPkceS256 } from './crypto.js';
import { RateLimiter } from './rate-limit.js';

describe('PKCE', () => {
  it('matches the RFC 7636 example', () => {
    expect(verifyPkceS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true);
    expect(verifyPkceS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXl', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(false);
    expect(verifyPkceS256('short', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(false);
  });
});

describe('canonical JSON', () => {
  it('ignores key order and undefined values', () => {
    expect(canonicalJson({ b: 1, a: [1, { d: 2, c: undefined }] })).toBe(canonicalJson({ a: [1, { d: 2 }], b: 1 }));
  });
});

describe('rate limiter', () => {
  it('allows the limit per window and then refuses', () => {
    let now = 0;
    const limiter = new RateLimiter(2, 1000, () => now);
    expect([limiter.take('a'), limiter.take('a'), limiter.take('a')]).toEqual([true, true, false]);
    expect(limiter.take('b')).toBe(true);
    now = 1000;
    expect(limiter.take('a')).toBe(true);
  });
});

describe('configuration', () => {
  const production = {
    MCP_ROLE: 'resource',
    GOOGLE_CLOUD_PROJECT: 'fyi-7fa4a',
    MCP_ISSUER: 'https://mcp-auth-314903008502.us-central1.run.app',
    MCP_RESOURCE: 'https://mcp-314903008502.us-central1.run.app/mcp',
    MCP_FIREBASE_API_KEY: 'public-web-key',
    MCP_SIGNER_SERVICE_ACCOUNT: 'mcp-signer@fyi-7fa4a.iam.gserviceaccount.com',
  };

  it('defaults draft writes off and allows only ChatGPT', () => {
    const config = loadConfig(production);
    expect(config.writesEnabled).toBe(false);
    expect(config.killSwitch).toBe(false);
    expect(config.serviceAuthMode).toBe('oidc');
    expect(config.allowedClientIds).toEqual(['https://chatgpt.com/oauth/client.json']);
    expect(config.siteOrigin).toBe('https://1907.fyi');
  });

  it('refuses local shortcuts and plain HTTP outside the emulators', () => {
    expect(() => loadConfig({ ...production, MCP_SERVICE_AUTH_MODE: 'local' })).toThrow(/emulators/);
    expect(() => loadConfig({ ...production, MCP_LOCAL_CLIENT_DOCUMENTS: '{}' })).toThrow(/emulators/);
    expect(() => loadConfig({ ...production, MCP_ISSUER: 'http://localhost:9000' })).toThrow(/https/);
    expect(() => loadConfig({ ...production, MCP_SIGNER_SERVICE_ACCOUNT: '' })).toThrow(/SIGNER/);
    expect(() => loadConfig({ ...production, MCP_ROLE: 'auth' })).toThrow(/RESOURCE_SERVICE_ACCOUNT/);
    expect(() => loadConfig({ ...production, MCP_ACCESS_TOKEN_TTL_SECONDS: '7200' })).toThrow(/3600/);
  });
});
