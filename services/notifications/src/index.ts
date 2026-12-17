import { pathToFileURL } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { authorizeTick, type TokenVerifier } from './auth.js';
import { loadConfig, type NotificationsConfig } from './config.js';
import { createAdminNotificationDb } from './firestore.js';
import { createFcmAdapter } from './fcm.js';
import { runTick, type TickSummary } from './processor.js';

export type AppOptions = {
  config: NotificationsConfig;
  runTick: () => Promise<TickSummary>;
  verifyOidc?: TokenVerifier;
};

export function createApp(options: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb', strict: false }));
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (error && typeof error === 'object' && 'type' in error && (error as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'bad request' });
      return;
    }
    next(error);
  });

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.post('/v1/tick', async (req, res) => {
    const allowed = await authorizeTick({
      authorization: req.get('authorization') ?? undefined,
      testSecretHeader: req.get('x-notification-test-secret') ?? undefined,
      config: options.config,
      ...(options.verifyOidc ? { verifyOidc: options.verifyOidc } : {}),
    });
    if (!allowed) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    try {
      const summary = await options.runTick();
      res.status(200).json(summary);
    } catch (error) {
      console.error('notification tick failed', error instanceof Error ? error.name : 'error');
      res.status(500).json({ error: 'tick failed' });
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });
  return app;
}

export function start(): void {
  const config = loadConfig();
  const db = createAdminNotificationDb(config);
  const fcm = createFcmAdapter();
  const app = createApp({
    config,
    runTick: () => runTick({ db, fcm, config }),
  });
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`notification processor listening on ${config.port}`);
  });
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) start();
