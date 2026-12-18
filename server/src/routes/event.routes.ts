import { Router } from 'express';
import type { AppEnv } from '../config/env.js';
import { getEventStatusSnapshot } from '../services/event.service.js';

export function createEventRouter(env: AppEnv): Router {
  const router = Router();

  router.get('/status', async (_req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const snapshot = await getEventStatusSnapshot(env);
      res.json({
        ok: true,
        event: snapshot,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
