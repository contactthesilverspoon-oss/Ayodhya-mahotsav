import { Router } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { requireStaffAuth, requireVoterAuth } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  createAuthRateLimiter,
  issueCsrfToken,
} from '../middleware/security.js';
import {
  STAFF_COOKIE_NAME,
  VOTER_COOKIE_NAME,
  getAuthCookieOptions,
  loginStaff,
  signVoterSessionToken,
} from '../services/auth.service.js';
import { resolveOrIssueInstallCookie } from '../services/deviceRisk.service.js';
import type { GoogleTokenVerifier } from '../services/googleAuth.service.js';
import { getVoterEligibilityStatus } from '../services/vote.service.js';
import {
  generateRandomToken,
  signToken,
  verifySignedToken,
} from '../utils/crypto.js';

const OAUTH_STATE_COOKIE = 'am_google_oauth_state';

const staffLoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(200),
});

const googleVerifySchema = z.object({
  idToken: z.string().trim().min(10).max(4096),
});

export function createAuthRouter(
  env: AppEnv,
  googleVerifier: GoogleTokenVerifier
): Router {
  const router = Router();
  const authLimiter = createAuthRateLimiter(env);

  router.get('/csrf', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const csrfToken = issueCsrfToken(res, env);
    res.json({ ok: true, csrfToken });
  });

  router.post('/staff/login', authLimiter, async (req, res, next) => {
    try {
      const parsed = staffLoginSchema.parse(req.body);
      const result = await loginStaff({
        email: parsed.email,
        password: parsed.password,
        env,
        ipHash: req.ipHash ?? null,
      });

      res.cookie(
        STAFF_COOKIE_NAME,
        result.token,
        getAuthCookieOptions(env.isProduction, 8 * 60 * 60 * 1000)
      );

      res.json({
        ok: true,
        user: result.user,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/staff/logout', (_req, res) => {
    res.clearCookie(STAFF_COOKIE_NAME, {
      httpOnly: true,
      secure: env.isProduction,
      sameSite: 'lax',
      path: '/',
    });
    res.json({ ok: true });
  });

  router.get(
    '/staff/me',
    requireStaffAuth(env, ['admin', 'mediator']),
    (req, res) => {
      res.json({
        ok: true,
        user: req.staffUser,
      });
    }
  );

  router.post('/google/verify', authLimiter, async (req, res, next) => {
    try {
      const parsed = googleVerifySchema.parse(req.body);
      const identity = await googleVerifier.verifyIdToken(parsed.idToken);

      resolveOrIssueInstallCookie(req, res, env);

      const sessionJwt = signVoterSessionToken(identity, env);
      res.cookie(
        VOTER_COOKIE_NAME,
        sessionJwt,
        getAuthCookieOptions(env.isProduction, 2 * 60 * 60 * 1000)
      );

      const eligibility = await getVoterEligibilityStatus(env, identity.sub);

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        voter: {
          name: identity.name,
          email: identity.email,
          hasVoted: eligibility.hasVoted,
          votedAt: eligibility.votedAt,
          voteReviewStatus: eligibility.voteReviewStatus,
          hasProfile: eligibility.hasProfile,
          profile: eligibility.profile,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/google', authLimiter, (req, res, next) => {
    try {
      if (!googleVerifier.getAuthorizationUrl) {
        throw new AppError('Google OAuth redirect is unavailable.', 503, 'GOOGLE_OAUTH_UNCONFIGURED');
      }
      const state = generateRandomToken(24);
      const returnPath =
        typeof req.query.returnTo === 'string' && req.query.returnTo.startsWith('/')
          ? req.query.returnTo
          : '/';
      const payload = JSON.stringify({ state, returnPath });
      res.cookie(OAUTH_STATE_COOKIE, signToken(payload, env.csrfSecret), {
        httpOnly: true,
        secure: env.isProduction,
        sameSite: 'lax',
        path: '/',
        maxAge: 10 * 60 * 1000,
      });

      const authUrl = googleVerifier.getAuthorizationUrl(state);
      res.redirect(authUrl);
    } catch (err) {
      next(err);
    }
  });

  router.get('/google/callback', authLimiter, async (req, res, next) => {
    try {
      if (!googleVerifier.exchangeAuthorizationCode) {
        throw new AppError('Google OAuth callback is unavailable.', 503, 'GOOGLE_OAUTH_UNCONFIGURED');
      }

      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const stateCookieRaw = (req.cookies as Record<string, unknown> | undefined)?.[
        OAUTH_STATE_COOKIE
      ];

      if (!code || !state || typeof stateCookieRaw !== 'string') {
        throw new AppError('Invalid OAuth callback state.', 400, 'INVALID_OAUTH_STATE');
      }

      const verifiedStateJson = verifySignedToken(stateCookieRaw, env.csrfSecret);
      if (!verifiedStateJson) {
        throw new AppError('Tampered OAuth callback state.', 403, 'INVALID_OAUTH_STATE');
      }

      const parsedState = JSON.parse(verifiedStateJson) as {
        state: string;
        returnPath: string;
      };
      if (parsedState.state !== state) {
        throw new AppError('OAuth state mismatch.', 403, 'INVALID_OAUTH_STATE');
      }

      res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });

      const identity = await googleVerifier.exchangeAuthorizationCode(code);
      resolveOrIssueInstallCookie(req, res, env);

      const sessionJwt = signVoterSessionToken(identity, env);
      res.cookie(
        VOTER_COOKIE_NAME,
        sessionJwt,
        getAuthCookieOptions(env.isProduction, 2 * 60 * 60 * 1000)
      );

      const primaryOrigin = env.allowedOrigins[0] ?? 'http://localhost:5173';
      const safePath = parsedState.returnPath.startsWith('/') ? parsedState.returnPath : '/';
      res.redirect(`${primaryOrigin}${safePath}`);
    } catch (err) {
      next(err);
    }
  });

  router.post('/voter/logout', (_req, res) => {
    res.clearCookie(VOTER_COOKIE_NAME, {
      httpOnly: true,
      secure: env.isProduction,
      sameSite: 'lax',
      path: '/',
    });
    res.json({ ok: true });
  });

  router.get('/voter/me', requireVoterAuth(env), async (req, res, next) => {
    try {
      const voter = req.voter!;
      const eligibility = await getVoterEligibilityStatus(env, voter.sub);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        voter: {
          name: voter.name,
          email: voter.email,
          hasVoted: eligibility.hasVoted,
          votedAt: eligibility.votedAt,
          voteReviewStatus: eligibility.voteReviewStatus,
          hasProfile: eligibility.hasProfile,
          profile: eligibility.profile,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
