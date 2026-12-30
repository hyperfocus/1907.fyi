import { pathToFileURL } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { authorizeTick, type TokenVerifier } from './auth.js';
import { loadConfig, type NotificationsConfig } from './config.js';
import { createAdminNotificationDb } from './firestore.js';
import { createFcmAdapter } from './fcm.js';
import { healthPayload } from './health.js';
import { selectMemberAuthorization } from './member-auth.js';
import { runTick, type TickSummary } from './processor.js';
import { sendCurrentDeviceTest } from './test-push.js';

export type AppOptions = {
  config: NotificationsConfig;
  runTick: () => Promise<TickSummary>;
  verifyOidc?: TokenVerifier;
  sendTestPush?: (input: {
    authorization: string | undefined;
    origin: string | undefined;
    deviceId: unknown;
    requestId: unknown;
  }) => Promise<{ status: number; body: Record<string, unknown> }>;
};

const TEST_PUSH_PATHS = [
  '/v1/test-push',
  '/v1/test-push/',
  '/notifications/v1/test-push',
  '/notifications/v1/test-push/',
];

export function createApp(options: AppOptions): Express {
  const { httpMode, authMode } = options.config;
  const combined = httpMode === 'combined' && authMode === 'test';
  const serveProcessor = httpMode === 'processor' || combined;
  const serveMember = httpMode === 'member' || combined;
  if (!serveProcessor && !serveMember) {
    throw new Error('Refusing to start without a valid NOTIFICATIONS_HTTP_MODE for this environment.');
  }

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

  const sendHealth = (_req: Request, res: Response) => {
    res.status(200).json(healthPayload(httpMode));
  };
  // Cloud Run does not forward `/healthz` to the container. `/health` is the reachable diagnostic.
  app.get('/health', sendHealth);
  app.get('/healthz', sendHealth);

  if (serveProcessor) {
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
  }

  const handleTestPush = async (req: Request, res: Response) => {
    if (!options.sendTestPush) {
      res.status(503).json({ error: 'unavailable', message: 'Test delivery is not configured.' });
      return;
    }
    try {
      const result = await options.sendTestPush({
        authorization: selectMemberAuthorization({
          authorization: req.get('authorization') ?? undefined,
          forwardedAuthorization: req.get('x-forwarded-authorization') ?? undefined,
          firebaseAuthorization: req.get('x-1907-firebase-authorization') ?? undefined,
        }),
        origin: req.get('origin') ?? undefined,
        deviceId: req.body?.deviceId,
        requestId: req.body?.requestId,
      });
      res.status(result.status).json(result.body);
    } catch {
      res.status(500).json({ ok: false, accepted: false, error: 'delivery_failed', message: 'The test notification could not be sent.' });
    }
  };
  if (serveMember) {
    for (const path of TEST_PUSH_PATHS) {
      app.post(path, handleTestPush);
    }
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });
  return app;
}

export function start(env: NodeJS.ProcessEnv = process.env): void {
  const config = loadConfig(env);
  const db = createAdminNotificationDb(config);
  const fcm = createFcmAdapter();
  const app = createApp({
    config,
    runTick: () => runTick({ db, fcm, config }),
    sendTestPush: (input) => sendCurrentDeviceTest({ db, fcm, config, ...input }),
  });
  app.listen(config.port, '0.0.0.0', () => {
    console.log(`notification ${config.httpMode} service listening on ${config.port}`);
    if (config.httpMode === 'processor' && (!config.oidcAudience || !config.oidcEmail)) {
      console.error('scheduler OIDC audience or identity is not configured; every tick will be rejected');
    }
  });
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) start();
