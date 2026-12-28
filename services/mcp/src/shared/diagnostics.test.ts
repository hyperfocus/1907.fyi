import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listen, send } from '../http-testing.js';
import { requestDiagnostics } from './diagnostics.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
  vi.restoreAllMocks();
});

describe('request diagnostics', () => {
  it('lets the request continue and records a completed health check', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line) => {
      logs.push(String(line));
    });
    const app = express();
    app.use(requestDiagnostics('resource'));
    app.get('/health', (_req, res) => {
      res.json({ ok: true });
    });
    const running = await listen(app);
    close = running.close;
    const response = await send(running.port, { path: '/health', host: `127.0.0.1:${running.port}` });
    expect(response.status).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    await vi.waitFor(() => {
      expect(logs.some((line) => line.includes('"event":"mcp_request"') && line.includes('"route":"/health"'))).toBe(true);
    });
  });
});
