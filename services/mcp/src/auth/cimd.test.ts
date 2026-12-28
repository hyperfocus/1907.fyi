import { describe, expect, it } from 'vitest';
import { CHATGPT_CLIENT, CHATGPT_REDIRECT } from '../testing.js';
import { ClientResolutionError, ClientResolver } from './cimd.js';

/** The shape ChatGPT publishes at https://chatgpt.com/oauth/client.json (checked December 2026). */
const chatgptDocument = {
  client_id: CHATGPT_CLIENT,
  client_uri: 'https://chatgpt.com/',
  redirect_uris: [CHATGPT_REDIRECT],
  client_name: 'ChatGPT',
  token_endpoint_auth_method: 'private_key_jwt',
  token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
  grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
  response_types: ['code'],
  jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
};

function resolver(document: unknown, fetched: string[] = []) {
  return new ClientResolver({
    allowedClientIds: [CHATGPT_CLIENT],
    allowedRedirectUris: [CHATGPT_REDIRECT],
    fetcher: async (url) => {
      fetched.push(url);
      return document;
    },
  });
}

describe('client ID metadata documents', () => {
  it("accepts ChatGPT's published document, which allows public-client token exchange", async () => {
    const client = await resolver(chatgptDocument).resolve(CHATGPT_CLIENT);
    expect(client).toEqual({
      clientId: CHATGPT_CLIENT,
      clientName: 'ChatGPT',
      redirectUris: [CHATGPT_REDIRECT],
      supportsRefresh: true,
    });
  });

  it('treats a client that does not list refresh_token as unable to stay connected', async () => {
    const client = await resolver({ ...chatgptDocument, grant_types: ['authorization_code'] }).resolve(CHATGPT_CLIENT);
    expect(client.supportsRefresh).toBe(false);
    const { grant_types: _grantTypes, ...withoutGrantTypes } = chatgptDocument;
    const omitted = await resolver(withoutGrantTypes).resolve(CHATGPT_CLIENT);
    expect(omitted.supportsRefresh).toBe(false);
  });

  it('never fetches a client id outside the allowlist', async () => {
    const fetched: string[] = [];
    await expect(resolver(chatgptDocument, fetched).resolve('https://evil.example/client.json')).rejects.toBeInstanceOf(ClientResolutionError);
    expect(fetched).toEqual([]);
  });

  it('rejects documents that do not match their URL or cannot use PKCE without a secret', async () => {
    await expect(resolver({ ...chatgptDocument, client_id: 'https://evil.example/client.json' }).resolve(CHATGPT_CLIENT)).rejects.toBeInstanceOf(ClientResolutionError);
    await expect(resolver({ ...chatgptDocument, token_endpoint_auth_methods_supported: ['private_key_jwt'] }).resolve(CHATGPT_CLIENT)).rejects.toBeInstanceOf(ClientResolutionError);
    const { token_endpoint_auth_methods_supported: _plural, ...legacy } = chatgptDocument;
    await expect(resolver(legacy).resolve(CHATGPT_CLIENT)).rejects.toBeInstanceOf(ClientResolutionError);
  });

  it('keeps only redirect URIs on the server allowlist', async () => {
    const client = await resolver({ ...chatgptDocument, redirect_uris: [CHATGPT_REDIRECT, 'https://chatgpt.com/other'] }).resolve(CHATGPT_CLIENT);
    expect(client.redirectUris).toEqual([CHATGPT_REDIRECT]);
  });
});
