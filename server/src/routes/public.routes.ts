import { Router } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import {
  resolveStoredAwardCategory,
  type ParticipantAwardCategory,
} from '../constants/awards.js';
import { requireVoterAuth } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  createAuthRateLimiter,
  createVoteRateLimiter,
} from '../middleware/security.js';
import { Influencer } from '../models/Influencer.js';
import { resolveOrIssueInstallCookie } from '../services/deviceRisk.service.js';
import { getEventStatusSnapshot } from '../services/event.service.js';
import {
  createAnonymizerDetector,
  createGeoCountryVerifier,
  evaluateVoterLocationAndPrivacy,
  type AnonymizerDetector,
  type GeoCountryVerifier,
} from '../services/geoLocation.service.js';
import type { TurnstileVerifier } from '../services/turnstile.service.js';
import { submitVote } from '../services/vote.service.js';
import {
  getDecryptedVoterProfileBySub,
  submitVoterProfile,
} from '../services/voterProfile.service.js';

const submitVoteSchema = z.object({
  influencerSlug: z.string().trim().min(2).max(80),
  turnstileToken: z.string().trim().min(5).max(4096),
  clientSignals: z
    .object({
      timezone: z.string().trim().max(64).optional(),
      language: z.string().trim().max(32).optional(),
      platform: z.string().trim().max(48).optional(),
      screenBucket: z.string().trim().max(32).optional(),
    })
    .optional(),
});

export interface PublicInfluencerDto {
  slug: string;
  fullName: string;
  awardCategory: ParticipantAwardCategory;
  profilePhotoUrl: string;
  instagramUrl: string;
  bio: string | null;
}

const PUBLIC_PROFILE_CACHE_TTL_MS = 15_000;
const PUBLIC_PROFILE_CACHE_MAX_ITEMS = 2000;
const publicProfileCache = new Map<
  string,
  { data: PublicInfluencerDto; expiresAtMs: number }
>();

export function invalidatePublicInfluencerCache(slug?: string): void {
  if (slug) {
    publicProfileCache.delete(slug.trim().toLowerCase());
  } else {
    publicProfileCache.clear();
  }
}

export function createPublicAndVotingRouter(
  env: AppEnv,
  turnstileVerifier: TurnstileVerifier,
  geoCountryVerifier: GeoCountryVerifier = createGeoCountryVerifier(env),
  anonymizerDetector: AnonymizerDetector = createAnonymizerDetector(env)
): Router {
  const router = Router();
  const voteLimiter = createVoteRateLimiter(env);
  const voterProfileLimiter = createAuthRateLimiter(env);

  // Single approved influencer lookup only (NO public influencer directory).
  router.get('/public/influencers/:slug', async (req, res, next) => {
    try {
      const slug = String(req.params.slug ?? '').trim().toLowerCase();
      const nowMs = Date.now();
      let cachedProfile: PublicInfluencerDto | null = null;

      if (env.nodeEnv !== 'test') {
        const hit = publicProfileCache.get(slug);
        if (hit && hit.expiresAtMs > nowMs) {
          cachedProfile = hit.data;
        }
      }

      if (!cachedProfile) {
        const influencer = await Influencer.findOne({
          slug,
          approvalStatus: 'approved',
          isActive: true,
          publicLinkActive: true,
          deletedAt: null,
        })
          .select('slug fullName awardCategory profilePhotoUrl instagramUrl bio')
          .lean();

        if (!influencer) {
          throw new AppError(
            'Influencer profile not found or not currently open for voting.',
            404,
            'INFLUENCER_NOT_FOUND'
          );
        }

        cachedProfile = {
          slug: influencer.slug,
          fullName: influencer.fullName,
          awardCategory: resolveStoredAwardCategory(influencer.awardCategory),
          profilePhotoUrl: influencer.profilePhotoUrl,
          instagramUrl: influencer.instagramUrl,
          bio: influencer.bio,
        };

        if (env.nodeEnv !== 'test') {
          if (publicProfileCache.size >= PUBLIC_PROFILE_CACHE_MAX_ITEMS) {
            publicProfileCache.clear();
          }
          publicProfileCache.set(slug, {
            data: cachedProfile,
            expiresAtMs: nowMs + PUBLIC_PROFILE_CACHE_TTL_MS,
          });
        }
      }

      const event = await getEventStatusSnapshot(env);

      res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=15');
      res.json({
        ok: true,
        influencer: cachedProfile,
        event: {
          eventName: event.eventName,
          votingStatus: event.votingStatus,
          startAt: event.startAt,
          endAt: event.endAt,
          timezone: event.timezone,
          pauseReason: event.pauseReason,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/voter/device-context', async (req, res, next) => {
    try {
      resolveOrIssueInstallCookie(req, res, env);
      const geoEvaluation = await evaluateVoterLocationAndPrivacy({
        rawIp: req.trustedClientIp || req.ip || 'unknown',
        geoVerifier: geoCountryVerifier,
        anonymizerDetector,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        geo: {
          votingAllowed: geoEvaluation.allowed,
          code: geoEvaluation.errorCode,
          message: geoEvaluation.voterMessage,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/voter/profile',
    requireVoterAuth(env),
    async (req, res, next) => {
      try {
        res.setHeader('Cache-Control', 'no-store');
        const profile = await getDecryptedVoterProfileBySub(env, req.voter!.sub);
        res.json({
          ok: true,
          hasProfile: Boolean(profile),
          profile: profile
            ? {
                fullName: profile.fullName,
                verifiedEmail: profile.verifiedEmail,
                age: profile.age,
                residentialAddress: profile.residentialAddress,
                phone: profile.phone,
                submittedAt: profile.submittedAt.toISOString(),
              }
            : null,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/voter/profile',
    voterProfileLimiter,
    requireVoterAuth(env),
    async (req, res, next) => {
      try {
        res.setHeader('Cache-Control', 'no-store');
        resolveOrIssueInstallCookie(req, res, env);

        const profile = await submitVoterProfile({
          env,
          voter: req.voter!,
          input: req.body,
          remoteIp: req.trustedClientIp || req.ip || 'unknown',
          geoCountryVerifier,
          anonymizerDetector,
        });

        res.status(201).json({
          ok: true,
          profile: {
            fullName: profile.fullName,
            verifiedEmail: profile.verifiedEmail,
            age: profile.age,
            residentialAddress: profile.residentialAddress,
            phone: profile.phone,
            submittedAt: profile.submittedAt.toISOString(),
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/votes',
    voteLimiter,
    requireVoterAuth(env),
    async (req, res, next) => {
      try {
        res.setHeader('Cache-Control', 'no-store');
        const parsed = submitVoteSchema.parse(req.body);
        const installContext = resolveOrIssueInstallCookie(req, res, env);

        const clientSignals = parsed.clientSignals
          ? {
              ...(parsed.clientSignals.timezone
                ? { timezone: parsed.clientSignals.timezone }
                : {}),
              ...(parsed.clientSignals.language
                ? { language: parsed.clientSignals.language }
                : {}),
              ...(parsed.clientSignals.platform
                ? { platform: parsed.clientSignals.platform }
                : {}),
              ...(parsed.clientSignals.screenBucket
                ? { screenBucket: parsed.clientSignals.screenBucket }
                : {}),
            }
          : undefined;

        const result = await submitVote({
          env,
          voter: req.voter!,
          influencerSlug: parsed.influencerSlug,
          turnstileToken: parsed.turnstileToken,
          remoteIp: req.trustedClientIp || req.ip || 'unknown',
          installContext,
          ...(clientSignals ? { clientSignals } : {}),
          turnstileVerifier,
          geoCountryVerifier,
          anonymizerDetector,
        });

        res.status(201).json({
          ok: true,
          vote: result,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
