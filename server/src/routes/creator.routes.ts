import { Router } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { AWARD_CATEGORIES } from '../constants/awards.js';
import {
  createAuthRateLimiter,
  createRegistrationRateLimiter,
} from '../middleware/security.js';
import {
  redeemCodeAndRegisterInfluencer,
  registerDirectInfluencer,
  verifyCodeAvailability,
} from '../services/accessCode.service.js';
import { createCloudinaryUploadSignature } from '../services/cloudinary.service.js';
import type { TurnstileVerifier } from '../services/turnstile.service.js';

const validateCodeSchema = z.object({
  accessCode: z.string().trim().min(8).max(64),
});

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

export function createCreatorRouter(
  env: AppEnv,
  turnstileVerifier: TurnstileVerifier
): Router {
  const router = Router();
  const codeLimiter = createAuthRateLimiter(env);
  const registrationLimiter = createRegistrationRateLimiter(env);

  router.post('/validate-code', codeLimiter, async (req, res, next) => {
    try {
      const parsed = validateCodeSchema.parse(req.body);
      const status = await verifyCodeAvailability(env, parsed.accessCode);
      res.json({
        ok: true,
        ...status,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/upload-signature', registrationLimiter, async (req, res, next) => {
    try {
      const parsed = uploadSignatureSchema.parse(req.body);
      if (parsed?.accessCode) {
        await verifyCodeAvailability(env, parsed.accessCode);
      }
      const uploadParams = createCloudinaryUploadSignature(env);
      res.json({
        ok: true,
        upload: uploadParams,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/register', registrationLimiter, async (req, res, next) => {
    try {
      const parsed = registerCreatorSchema.parse(req.body);
      const influencer = parsed.accessCode
        ? await redeemCodeAndRegisterInfluencer({
            env,
            input: {
              ...parsed,
              accessCode: parsed.accessCode,
            },
            ipHash: req.ipHash ?? null,
          })
        : await registerDirectInfluencer({
            env,
            input: {
              fullName: parsed.fullName,
              awardCategory: parsed.awardCategory,
              profilePhotoUrl: parsed.profilePhotoUrl,
              profilePhotoPublicId: parsed.profilePhotoPublicId,
              instagramUrl: parsed.instagramUrl,
              email: parsed.email,
              phone: parsed.phone,
              bio: parsed.bio,
              turnstileToken: parsed.turnstileToken,
            },
            remoteIp: req.trustedClientIp || req.ip || 'unknown',
            ipHash: req.ipHash ?? null,
            turnstileVerifier,
          });

      res.status(201).json({
        ok: true,
        registration: {
          id: influencer._id.toString(),
          fullName: influencer.fullName,
          awardCategory: influencer.awardCategory,
          approvalStatus: influencer.approvalStatus,
          registrationSource: influencer.registrationSource ?? 'direct',
          message:
            'Registration submitted successfully. Your unique voting link will be activated after administrator approval.',
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
