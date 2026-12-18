import { Router } from 'express';
import type { AppEnv } from '../config/env.js';
import type { ArchiveStorageDriver } from '../services/archiveStorage.service.js';
import type {
  AnonymizerDetector,
  GeoCountryVerifier,
} from '../services/geoLocation.service.js';
import type { GoogleTokenVerifier } from '../services/googleAuth.service.js';
import type { TurnstileVerifier } from '../services/turnstile.service.js';
import { createAdminRouter } from './admin.routes.js';
import { createAuthRouter } from './auth.routes.js';
import { createCreatorRouter } from './creator.routes.js';
import { createEventRouter } from './event.routes.js';
import { createHealthRouter } from './health.routes.js';
import { createPublicAndVotingRouter } from './public.routes.js';
import { createStaffRouter } from './staff.routes.js';

export interface ApiRouterDeps {
  googleTokenVerifier: GoogleTokenVerifier;
  turnstileVerifier: TurnstileVerifier;
  geoCountryVerifier: GeoCountryVerifier;
  anonymizerDetector: AnonymizerDetector;
  archiveStorageDriver?: ArchiveStorageDriver | undefined;
}

export function createApiRouter(env: AppEnv, deps: ApiRouterDeps): Router {
  const router = Router();

  router.use(
    '/',
    createHealthRouter(env, deps.geoCountryVerifier, deps.anonymizerDetector)
  );
  router.use('/auth', createAuthRouter(env, deps.googleTokenVerifier));
  router.use('/event', createEventRouter(env));
  router.use('/staff', createStaffRouter(env));
  router.use('/admin', createAdminRouter(env, deps.archiveStorageDriver));
  router.use(
    '/creators',
    createCreatorRouter(env, deps.googleTokenVerifier, deps.turnstileVerifier)
  );
  router.use(
    '/',
    createPublicAndVotingRouter(
      env,
      deps.turnstileVerifier,
      deps.geoCountryVerifier,
      deps.anonymizerDetector
    )
  );

  return router;
}
