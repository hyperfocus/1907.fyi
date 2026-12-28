import { describe, expect, it } from 'vitest';
import {
  approvedConnectionScopes,
  connectedAppsAvailable,
  requestIdFromLocation,
  safeClientRedirect,
  scopeLabels,
} from '../src/lib/mcp/connected-apps';

describe('connected apps (website side)', () => {
  it('stays hidden unless the build names an authorization service', () => {
    expect(import.meta.env.PUBLIC_MCP_AUTH_URL ?? '').toBe('');
    expect(connectedAppsAvailable()).toBe(false);
  });

  it('reads only a well-formed single-use request id from the fragment', () => {
    const id = `mcpreq_${'a'.repeat(43)}`;
    expect(requestIdFromLocation(`#request=${id}`)).toBe(id);
    expect(requestIdFromLocation('#request=mcpreq_short')).toBeNull();
    expect(requestIdFromLocation(`#request=${id}x`)).toBeNull();
    expect(requestIdFromLocation('')).toBeNull();
  });

  it('follows only https redirects back to ChatGPT', () => {
    expect(safeClientRedirect('https://chatgpt.com/connector_platform_oauth_redirect?code=x&state=y')).toContain('https://chatgpt.com/');
    expect(safeClientRedirect('http://chatgpt.com/connector_platform_oauth_redirect')).toBeNull();
    expect(safeClientRedirect('https://chatgpt.com.evil.example/')).toBeNull();
    expect(safeClientRedirect('javascript:alert(1)')).toBeNull();
  });

  it('lets the member decline persistent access without changing calendar or volunteer permissions', () => {
    const scopes = ['calendar.read', 'calendar.draft', 'volunteer.read', 'offline_access'];
    expect(approvedConnectionScopes(scopes, { stayConnected: true })).toEqual(scopes);
    expect(approvedConnectionScopes(scopes, { stayConnected: false })).toEqual(['calendar.read', 'calendar.draft', 'volunteer.read']);
    expect(approvedConnectionScopes(scopes, { readOnly: true, stayConnected: false })).toEqual(['calendar.read', 'volunteer.read']);
  });

  it('explains every scope the authorization service can request', () => {
    expect(Object.keys(scopeLabels).sort()).toEqual([
      'calendar.draft',
      'calendar.read',
      'offline_access',
      'volunteer.draft',
      'volunteer.read',
    ]);
  });
});
