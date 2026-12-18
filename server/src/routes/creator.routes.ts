import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { AWARD_CATEGORIES } from '../constants/awards.js';
import {
  assertBoundCodeActiveInDb,
  requireCreatorCodeSession,
  requireCreatorVerifiedAndAuthenticated,
} from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  createAuthRateLimiter,
  createRegistrationRateLimiter,
} from '../middleware/security.js';
import {
  redeemCodeAndRegisterInfluencer,
  verifyCodeAvailability,
} from '../services/accessCode.service.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  CREATOR_AUTH_COOKIE_NAME,
  CREATOR_CODE_COOKIE_NAME,
  getAuthCookieOptions,
  signCreatorAuthSessionToken,
  signCreatorCodeSessionToken,
  verifyCreatorAuthSessionToken,
  verifyCreatorCodeSessionToken,
} from '../services/auth.service.js';
import { createCloudinaryUploadSignature } from '../services/cloudinary.service.js';
import type { GoogleTokenVerifier } from '../services/googleAuth.service.js';
import type { TurnstileVerifier } from '../services/turnstile.service.js';
import { hmacSha256, normalizeAccessCode } from '../utils/crypto.js';

const CREATOR_ONBOARDING_COOKIE_MAX_AGE_MS = 30 * 60 * 1000;

const validateCodeSchema = z.object({
  accessCode: z.string().trim().min(8).max(64),
});

const creatorGoogleAuthSchema = z.object({
  idToken: z.string().trim().min(10).max(4096),
});

const logoutSchema = z
  .object({
    scope: z.enum(['auth', 'all']).optional(),
  })
  .optional();

const uploadSignatureSchema = z
  .object({
    accessCode: z.string().trim().min(8).max(64).optional(),
  })
  .optional();

const registerCreatorSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  awardCategory: z.enum(AWARD_CATEGORIES, {
    message:
      'Please choose one valid award category: Best Influencer Award, Best Vlogger Award, or Best Content Creator Award.',
  }),
  profilePhotoUrl: z
    .string()
    .trim()
    .url()
    .max(512)
    .refine((val) => val.startsWith('https://'), {
      message: 'Profile photo URL must use HTTPS.',
    }),
  profilePhotoPublicId: z.string().trim().max(256).optional(),
  instagramUrl: z.string().trim().url().max(300),
  email: z.string().trim().email().max(254),
  phone: z
    .string()
    .trim()
    .min(7)
    .max(20)
    .refine((val) => val.replace(/\D/g, '').length >= 10, {
      message: 'Phone number must include at least 10 digits.',
    }),
  bio: z.string().trim().max(500).optional(),
  turnstileToken: z.string().trim().min(5).max(4096).optional(),
  accessCode: z
    .string()
    .trim()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
});

function clearCreatorOnboardingCookies(
  res: Response,
  isProduction: boolean,
  scope: 'auth' | 'all'
) {
  const clearOptions = {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax' as const,
    path: '/',
  };
  res.clearCookie(CREATOR_AUTH_COOKIE_NAME, clearOptions);
  if (scope === 'all') {
    res.clearCookie(CREATOR_CODE_COOKIE_NAME, clearOptions);
  }
}

export function createCreatorRouter(
  env: AppEnv,
  googleVerifier: GoogleTokenVerifier,
  turnstileVerifier: TurnstileVerifier
): Router {
  const router = Router();
  const codeLimiter = createAuthRateLimiter(env);
  const registrationLimiter = createRegistrationRateLimiter(env);

  router.get('/session', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');

    const cookies = req.cookies as Record<string, unknown> | undefined;
    const codeToken = cookies?.[CREATOR_CODE_COOKIE_NAME];
    if (typeof codeToken !== 'string' || codeToken.length === 0) {
      clearCreatorOnboardingCookies(res, env.isProduction, 'all');
      res.json({
        ok: true,
        codeVerified: false,
        authenticated: false,
        entry: null,
        participantAuth: null,
      });
      return;
    }

    let codeSession;
    try {
      codeSession = verifyCreatorCodeSessionToken(codeToken, env);
      await assertBoundCodeActiveInDb(codeSession.codeId, codeSession.codeHash);
    } catch {
      clearCreatorOnboardingCookies(res, env.isProduction, 'all');
      res.json({
        ok: true,
        codeVerified: false,
        authenticated: false,
        entry: null,
        participantAuth: null,
      });
      return;
    }

    const entry = {
      label: codeSession.label,
      codeLast4: codeSession.codeLast4,
      expiresAt: codeSession.codeExpiresAtIso,
    };

    const authToken = cookies?.[CREATOR_AUTH_COOKIE_NAME];
    if (typeof authToken !== 'string' || authToken.length === 0) {
      res.json({
        ok: true,
        codeVerified: true,
        authenticated: false,
        entry,
        participantAuth: null,
      });
      return;
    }

    try {
      const authSession = verifyCreatorAuthSessionToken(authToken, env);
      if (
        authSession.codeId !== codeSession.codeId ||
        authSession.codeHash !== codeSession.codeHash
      ) {
        clearCreatorOnboardingCookies(res, env.isProduction, 'auth');
        res.json({
          ok: true,
          codeVerified: true,
          authenticated: false,
          entry,
          participantAuth: null,
        });
        return;
      }

      res.json({
        ok: true,
        codeVerified: true,
        authenticated: true,
        entry,
        participantAuth: {
          email: authSession.email,
          name: authSession.name,
        },
      });
    } catch {
      clearCreatorOnboardingCookies(res, env.isProduction, 'auth');
      res.json({
        ok: true,
        codeVerified: true,
        authenticated: false,
        entry,
        participantAuth: null,
      });
    }
  });

  router.post('/validate-code', codeLimiter, async (req, res, next) => {
    try {
      const parsed = validateCodeSchema.parse(req.body);
      const verified = await verifyCodeAvailability(env, parsed.accessCode);

      const codeToken = signCreatorCodeSessionToken(
        {
          codeId: verified.codeId,
          codeHash: verified.codeHash,
          codeLast4: verified.codeLast4,
          label: verified.label,
          codeExpiresAtIso: verified.expiresAt,
        },
        env
      );

      res.cookie(
        CREATOR_CODE_COOKIE_NAME,
        codeToken,
        getAuthCookieOptions(env.isProduction, CREATOR_ONBOARDING_COOKIE_MAX_AGE_MS)
      );
      clearCreatorOnboardingCookies(res, env.isProduction, 'auth');

      await recordAuditLog({
        actorRole: 'creator',
        action: 'ACCESS_CODE_VERIFIED',
        targetType: 'RegistrationAccessCode',
        targetId: verified.codeId,
        outcome: 'success',
        metadata: {
          codeLast4: verified.codeLast4,
          label: verified.label,
        },
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        valid: true,
        label: verified.label,
        codeLast4: verified.codeLast4,
        expiresAt: verified.expiresAt,
      });
    } catch (err) {
      if (err instanceof AppError) {
        await recordAuditLog({
          actorRole: 'creator',
          action: 'ACCESS_CODE_VALIDATION_FAILED',
          targetType: 'RegistrationAccessCode',
          outcome: 'blocked',
          metadata: { errorCode: err.code },
          ipHash: req.ipHash ?? null,
        });
      }
      next(err);
    }
  });

  router.post(
    '/auth/google',
    codeLimiter,
    requireCreatorCodeSession(env),
    async (req, res, next) => {
      try {
        const parsed = creatorGoogleAuthSchema.parse(req.body);
        const identity = await googleVerifier.verifyIdToken(parsed.idToken);
        const codeSession = req.creatorCodeSession!;

        const authToken = signCreatorAuthSessionToken(
          {
            sub: identity.sub,
            email: identity.email,
            name: identity.name,
            codeId: codeSession.codeId,
            codeHash: codeSession.codeHash,
            codeLast4: codeSession.codeLast4,
          },
          env
        );

        res.cookie(
          CREATOR_AUTH_COOKIE_NAME,
          authToken,
          getAuthCookieOptions(env.isProduction, CREATOR_ONBOARDING_COOKIE_MAX_AGE_MS)
        );

        await recordAuditLog({
          actorId: hmacSha256(
            env.voterIdentityHmacSecret,
            `creator-google:${identity.sub}`
          ),
          actorRole: 'creator',
          action: 'PARTICIPANT_REG_LOGIN_SUCCESS',
          targetType: 'RegistrationAccessCode',
          targetId: codeSession.codeId,
          outcome: 'success',
          metadata: {
            codeLast4: codeSession.codeLast4,
          },
          ipHash: req.ipHash ?? null,
        });

        res.json({
          ok: true,
          participantAuth: {
            email: identity.email,
            name: identity.name,
          },
          entry: {
            label: codeSession.label,
            codeLast4: codeSession.codeLast4,
            expiresAt: codeSession.codeExpiresAtIso,
          },
        });
      } catch (err) {
        if (err instanceof AppError) {
          await recordAuditLog({
            actorRole: 'creator',
            action: 'PARTICIPANT_REG_LOGIN_FAILED',
            targetType: 'RegistrationAccessCode',
            targetId: req.creatorCodeSession?.codeId ?? null,
            outcome: 'blocked',
            metadata: { errorCode: err.code },
            ipHash: req.ipHash ?? null,
          });
        }
        next(err);
      }
    }
  );

  router.post('/logout', (req, res, next) => {
    try {
      const parsed = logoutSchema.parse(req.body);
      const scope = parsed?.scope === 'auth' ? 'auth' : 'all';
      clearCreatorOnboardingCookies(res, env.isProduction, scope);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/upload-signature',
    registrationLimiter,
    requireCreatorVerifiedAndAuthenticated(env),
    async (req, res, next) => {
      try {
        const parsed = uploadSignatureSchema.parse(req.body);
        if (parsed?.accessCode) {
          const normalizedCode = normalizeAccessCode(parsed.accessCode);
          const providedHash = hmacSha256(env.accessCodeHmacSecret, normalizedCode);
          if (providedHash !== req.creatorAuthSession!.codeHash) {
            throw new AppError(
              'Submitted access code does not match your verified session.',
              403,
              'ACCESS_CODE_REASSIGNMENT_BLOCKED'
            );
          }
        }
        const uploadParams = createCloudinaryUploadSignature(env);
        res.json({
          ok: true,
          upload: uploadParams,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/register',
    registrationLimiter,
    requireCreatorVerifiedAndAuthenticated(env),
    async (req, res, next) => {
      try {
        const parsed = registerCreatorSchema.parse(req.body);
        const codeSession = req.creatorCodeSession!;
        const authSession = req.creatorAuthSession!;

        const influencer = await redeemCodeAndRegisterInfluencer({
          env,
          input: parsed,
          session: {
            codeId: codeSession.codeId,
            codeHash: codeSession.codeHash,
            googleSub: authSession.sub,
            googleEmail: authSession.email,
          },
          remoteIp: req.trustedClientIp || req.ip || 'unknown',
          ipHash: req.ipHash ?? null,
          turnstileVerifier,
        });

        clearCreatorOnboardingCookies(res, env.isProduction, 'all');

        res.status(201).json({
          ok: true,
          registration: {
            id: influencer._id.toString(),
            fullName: influencer.fullName,
            awardCategory: influencer.awardCategory,
            approvalStatus: influencer.approvalStatus,
            registrationSource: influencer.registrationSource ?? 'code',
            message:
              'Registration submitted successfully. Your unique voting link will be activated after administrator approval.',
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
