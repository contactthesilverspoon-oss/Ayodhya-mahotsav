import { Router } from 'express';
import { getDatabaseHealth } from '../config/database.js';
import type { AppEnv } from '../config/env.js';
import {
  createAnonymizerDetector,
  createGeoCountryVerifier,
  type AnonymizerDetector,
  type GeoCountryVerifier,
} from '../services/geoLocation.service.js';

export function createHealthRouter(
  env: AppEnv,
  geoCountryVerifier: GeoCountryVerifier = createGeoCountryVerifier(env),
  anonymizerDetector: AnonymizerDetector = createAnonymizerDetector(env)
): Router {
  const router = Router();

  router.get('/health', async (_req, res, next) => {
    try {
      const dbHealth = getDatabaseHealth();
      const isHealthy = dbHealth.status === 'connected';
      const [geoIpDatabaseAvailable, anonymizerDetectionAvailable] =
        await Promise.all([
          geoCountryVerifier.isAvailable(),
          anonymizerDetector.isAvailable(),
        ]);

      res.status(isHealthy ? 200 : 503).json({
        ok: isHealthy,
        status: isHealthy ? 'ok' : 'degraded',
        service: 'ayodhya-mahotsav-api',
        environment: env.nodeEnv,
        uptimeSeconds: Number(process.uptime().toFixed(2)),
        timestamp: new Date().toISOString(),
        database: {
          status: dbHealth.status,
          readyState: dbHealth.readyState,
        },
        integrations: {
          cloudinaryConfigured: env.cloudinaryConfigured,
          turnstileConfigured: env.turnstileConfigured,
          googleOAuthConfigured: env.googleOAuthConfigured,
          archiveStorageConfigured: env.archiveStorageConfigured,
          archiveStorageMode: env.archiveStorageConfigured ? 'r2-s3' : 'local-ephemeral',
          voterVerificationMode: 'google-oauth-sub-turnstile-and-device-risk',
          geoRestrictionEnabled: true,
          geoRestrictionCountry: env.geoRestriction.allowedCountryCode,
          geoIpDatabaseAvailable,
          anonymizerDetectionAvailable,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
