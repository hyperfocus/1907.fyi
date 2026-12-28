import { describe, expect, it, vi } from 'vitest';
import { testConfig } from '../testing.js';
import { createIntrospector, IntrospectionUnavailableError, parseIntrospectionResult } from './introspection.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('createIntrospector', () => {
  it('returns an inactive token from a successful introspection response', async () => {
    const fetchImpl = vi.fn(async () => json({ active: false }));
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, { attempts: 1 });
    await expect(introspect('mcpat_unknown')).resolves.toEqual({ active: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a transient authorization-service failure and then succeeds', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({ active: false }, 503))
      .mockResolvedValueOnce(json({ active: true, memberUid: 'user-publisher', grantId: 'grant-1', exp: 2_000_000_000 }));
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, {
      attempts: 2,
      retryDelayMs: 0,
      sleep: async () => undefined,
    });
    await expect(introspect('mcpat_live')).resolves.toMatchObject({ active: true, memberUid: 'user-publisher' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reports an authorization-service outage instead of an inactive token', async () => {
    const fetchImpl = vi.fn(async () => json({ active: false }, 503));
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, {
      attempts: 2,
      retryDelayMs: 0,
      sleep: async () => undefined,
    });
    await expect(introspect('mcpat_live')).rejects.toBeInstanceOf(IntrospectionUnavailableError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('accepts a complete active-token response', async () => {
    const body = {
      active: true,
      memberUid: 'user-publisher',
      grantId: 'grant-1',
      clientId: 'https://chatgpt.com/oauth/client.json',
      scopes: ['calendar.read'],
      resource: 'https://mcp.example.test/mcp',
      exp: 2_000_000_000,
    };
    const fetchImpl = vi.fn(async () => json(body));
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, { attempts: 1 });
    await expect(introspect('mcpat_live')).resolves.toEqual(body);
  });

  it.each([
    ['an empty object', {}],
    ['a missing active field', { memberUid: 'user-publisher', grantId: 'grant-1', exp: 2_000_000_000 }],
    ['a non-boolean active field', { active: 'yes' }],
    ['a null body', null],
    ['an array body', [{ active: true }]],
    ['an active token without a member uid', { active: true, grantId: 'grant-1', exp: 2_000_000_000 }],
    ['an active token without a grant id', { active: true, memberUid: 'user-publisher', exp: 2_000_000_000 }],
    ['an active token without an expiry', { active: true, memberUid: 'user-publisher', grantId: 'grant-1' }],
    ['an active token with a non-numeric expiry', { active: true, memberUid: 'user-publisher', grantId: 'grant-1', exp: 'soon' }],
    ['an active token with a non-string member uid', { active: true, memberUid: 12, grantId: 'grant-1', exp: 2_000_000_000 }],
  ])('rejects %s as an invalid introspection response', async (_label, body) => {
    expect(() => parseIntrospectionResult(body, 200)).toThrow(IntrospectionUnavailableError);
    try {
      parseIntrospectionResult(body, 200);
    } catch (error) {
      expect(error).toMatchObject({ name: 'IntrospectionUnavailableError', reason: 'invalid_response' });
    }

    const fetchImpl = vi.fn(async () => json(body));
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, {
      attempts: 2,
      retryDelayMs: 0,
      sleep: async () => undefined,
    });
    await expect(introspect('mcpat_live')).rejects.toMatchObject({ name: 'IntrospectionUnavailableError', reason: 'invalid_response' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('retries a malformed introspection response and then accepts a valid one', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({ active: true, memberUid: 'user-publisher', grantId: 'grant-1', exp: 2_000_000_000 }));
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, {
      attempts: 2,
      retryDelayMs: 0,
      sleep: async () => undefined,
    });
    await expect(introspect('mcpat_live')).resolves.toMatchObject({ active: true, grantId: 'grant-1' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('treats invalid JSON as an invalid introspection response', async () => {
    const fetchImpl = vi.fn(async () => new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } }));
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, { attempts: 1 });
    await expect(introspect('mcpat_live')).rejects.toMatchObject({ name: 'IntrospectionUnavailableError', reason: 'invalid_response' });
  });

  it('times out a hung authorization service', async () => {
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
      });
    });
    const introspect = createIntrospector(testConfig({ role: 'resource' }), fetchImpl as unknown as typeof fetch, {
      timeoutMs: 20,
      attempts: 1,
    });
    await expect(introspect('mcpat_live')).rejects.toMatchObject({ name: 'IntrospectionUnavailableError', reason: 'timeout' });
  });
});
