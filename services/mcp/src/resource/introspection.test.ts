import { describe, expect, it, vi } from 'vitest';
import { testConfig } from '../testing.js';
import { createIntrospector, IntrospectionUnavailableError } from './introspection.js';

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
