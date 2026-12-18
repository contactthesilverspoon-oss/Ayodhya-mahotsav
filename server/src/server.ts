import http, { type Server } from 'node:http';
import { setTimeout } from 'node:timers';
import { createApp } from './app.js';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseHealth,
} from './config/database.js';
import { loadEnv } from './config/env.js';
import { getOrCreateEventConfig } from './services/event.service.js';
import {
  assertGeoIpReadyForServer,
  createAnonymizerDetector,
  createGeoCountryVerifier,
} from './services/geoLocation.service.js';
import { logEvent } from './utils/logger.js';

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const geoCountryVerifier = createGeoCountryVerifier(env);
  const anonymizerDetector = createAnonymizerDetector(env);

  const [geoIpDatabaseAvailable, anonymizerDetectionAvailable] =
    await Promise.all([
      assertGeoIpReadyForServer(env, geoCountryVerifier),
      anonymizerDetector.isAvailable(),
    ]);

  const app = createApp(env, {
    geoCountryVerifier,
    anonymizerDetector,
  });

  await connectDatabase(env.mongodbUri, env.mongodbDbName);

  if (getDatabaseHealth().status === 'connected') {
    await getOrCreateEventConfig(env);
  }

  const server: Server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.listen({ port: env.port, backlog: 2048 }, () => {
    logEvent('info', 'SERVER_LISTENING', {
      port: env.port,
      nodeEnv: env.nodeEnv,
      geoIpDatabaseAvailable,
      anonymizerDetectionAvailable,
    });
  });

  let isShuttingDown = false;

  const shutdown = (signal: string) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    console.info(`[server] Received ${signal}, shutting down gracefully...`);

    const forceExitTimer: NodeJS.Timeout = setTimeout(() => {
      console.error('[server] Forced shutdown after 10s timeout');
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    server.close(async (closeErr) => {
      if (closeErr) {
        console.error(`[server] Error closing HTTP server: ${closeErr.message}`);
      }
      try {
        await disconnectDatabase();
      } catch (dbErr) {
        const msg = dbErr instanceof Error ? dbErr.message : 'Unknown error';
        console.error(`[server] Error disconnecting database: ${msg}`);
      }
      process.exit(closeErr ? 1 : 0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  const message = err instanceof Error ? err.message : 'Unknown startup error';
  console.error(`[server] Fatal startup error: ${message}`);
  process.exit(1);
});
