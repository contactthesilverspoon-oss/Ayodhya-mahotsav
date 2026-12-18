import cookieParser from 'cookie-parser';
import express from 'express';
import type { Express } from 'express';
import type { AppEnv } from './config/env.js';
import type { ArchiveStorageDriver } from './services/archiveStorage.service.js';
import {
  createAnonymizerDetector,
  createGeoCountryVerifier,
  type AnonymizerDetector,
  type GeoCountryVerifier,
} from './services/geoLocation.service.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import {
  createBaseApiLimiter,
  createCorsMiddleware,
  createCsrfMiddleware,
  createHelmetMiddleware,
  createIpHashMiddleware,
  noSqlSanitizeMiddleware,
} from './middleware/security.js';
import { createApiRouter } from './routes/index.js';
import {
  LiveGoogleTokenVerifier,
  type GoogleTokenVerifier,
} from './services/googleAuth.service.js';
import {
  CloudflareTurnstileVerifier,
  type TurnstileVerifier,
} from './services/turnstile.service.js';

export interface AppDependencies {
  googleTokenVerifier?: GoogleTokenVerifier;
  turnstileVerifier?: TurnstileVerifier;
  archiveStorageDriver?: ArchiveStorageDriver;
  geoCountryVerifier?: GeoCountryVerifier;
  anonymizerDetector?: AnonymizerDetector;
}

export function createApp(env: AppEnv, deps: AppDependencies = {}): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy);

  app.use(createHelmetMiddleware());
  app.use(createCorsMiddleware(env.allowedOrigins));
  app.use(cookieParser(env.cookieSecret));
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(noSqlSanitizeMiddleware);
  app.use(createIpHashMiddleware(env));
  app.use('/api', createBaseApiLimiter(env));
  app.use('/api', createCsrfMiddleware(env));

  const googleTokenVerifier =
    deps.googleTokenVerifier ?? new LiveGoogleTokenVerifier(env);
  const turnstileVerifier =
    deps.turnstileVerifier ?? new CloudflareTurnstileVerifier(env.turnstileSecretKey);
  const geoCountryVerifier =
    deps.geoCountryVerifier ?? createGeoCountryVerifier(env);
  const anonymizerDetector =
    deps.anonymizerDetector ?? createAnonymizerDetector(env);

  app.use(
    '/api',
    createApiRouter(env, {
      googleTokenVerifier,
      turnstileVerifier,
      geoCountryVerifier,
      anonymizerDetector,
      archiveStorageDriver: deps.archiveStorageDriver,
    })
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(env.isProduction));

  return app;
}
