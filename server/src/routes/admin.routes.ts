import mongoose from 'mongoose';
import { Router } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import {
  ALL_PARTICIPANT_CATEGORIES,
  AWARD_CATEGORIES,
  resolveStoredAwardCategory,
} from '../constants/awards.js';
import { requireStaffAuth } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { AuditLog } from '../models/AuditLog.js';
import { DeviceRiskRecord } from '../models/DeviceRiskRecord.js';
import { ExportBatch } from '../models/ExportBatch.js';
import { Influencer } from '../models/Influencer.js';
import { Mediator } from '../models/Mediator.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import { Vote } from '../models/Vote.js';
import { VoterIdentity } from '../models/VoterIdentity.js';
import { VoterProfile } from '../models/VoterProfile.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  executeDeletion,
  previewDeletion,
} from '../services/delete.service.js';
import {
  getEventStatusSnapshot,
  pauseVoting,
  resumeVoting,
} from '../services/event.service.js';
import {
  createVoteArchiveBatch,
  streamArchiveBatchDownload,
  streamDirectDatasetExport,
  verifyArchiveBatchFile,
} from '../services/export.service.js';
import type { ArchiveStorageDriver } from '../services/archiveStorage.service.js';
import {
  getAuthoritativeAwardLeaderboard,
  reconcileInfluencerVoteCounts,
} from '../services/leaderboard.service.js';
import { resolveStaffActorsByIds } from '../services/staffLookup.service.js';
import { reviewVoteDecision } from '../services/vote.service.js';
import {
  decryptVoterProfileDoc,
  findMatchingProfileSubHashesBySearch,
} from '../services/voterProfile.service.js';
import { invalidatePublicInfluencerCache } from './public.routes.js';
import { hashPassword } from '../utils/crypto.js';
import {
  escapeRegExp,
  normalizeEmail,
  normalizeInstagramUrl,
  normalizePhone,
} from '../utils/sanitize.js';

const pauseSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

const createMediatorSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().min(7).max(20).optional(),
  password: z.string().min(10).max(200),
});

const updateMediatorSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().max(254).optional(),
  phone: z.string().trim().min(7).max(20).nullable().optional(),
  password: z.string().min(10).max(200).optional(),
});

const deletionFilterSchema = z
  .object({
    ids: z.array(z.string().trim()).max(500).optional(),
    approvalStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
    status: z.enum(['active', 'redeemed', 'revoked']).optional(),
    beforeDate: z.string().trim().optional(),
  })
  .optional();

const deletionPreviewSchema = z.object({
  resource: z.string().trim().min(1).max(40),
  mode: z.enum(['soft', 'permanent']).default('soft'),
  filter: deletionFilterSchema,
});

const deletionExecuteSchema = z.object({
  resource: z.string().trim().min(1).max(40),
  mode: z.enum(['soft', 'permanent']).default('soft'),
  confirmCount: z.number().int().min(1),
  permanentConfirm: z.string().trim().optional(),
  reason: z.string().trim().min(3).max(300),
  filter: deletionFilterSchema,
});

const createBatchSchema = z.object({
  format: z.enum(['csv', 'xlsx']).default('csv'),
  batchSizeLimit: z.coerce.number().int().min(1).max(300000).default(300000),
});

const rejectInfluencerSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

const reviewVoteSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  expectedStatus: z.enum(['approved', 'pending_review', 'rejected']).optional(),
  reason: z.string().trim().max(500).optional(),
});

const reconcileVotesSchema = z
  .object({
    dryRun: z.boolean().default(true),
  })
  .optional();

const approveInfluencerSchema = z
  .object({
    awardCategory: z.enum(AWARD_CATEGORIES).optional(),
  })
  .optional();

const updateInfluencerSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  awardCategory: z.enum(AWARD_CATEGORIES).optional(),
  bio: z.string().trim().max(500).nullable().optional(),
  instagramUrl: z.string().trim().url().max(300).optional(),
  email: z.string().trim().email().max(254).optional(),
  phone: z
    .string()
    .trim()
    .min(7)
    .max(20)
    .refine((val) => val.replace(/\D/g, '').length >= 10, {
      message: 'Phone number must include at least 10 digits.',
    })
    .optional(),
  isActive: z.boolean().optional(),
  publicLinkActive: z.boolean().optional(),
});

function getKolkataDayStartUtc(now = new Date()): Date {
  // Asia/Kolkata is fixed UTC+05:30 with no DST.
  const istOffsetMs = 330 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffsetMs);
  const utcMidnight = Date.UTC(
    istNow.getUTCFullYear(),
    istNow.getUTCMonth(),
    istNow.getUTCDate()
  );
  return new Date(utcMidnight - istOffsetMs);
}

export function createAdminRouter(
  env: AppEnv,
  archiveStorageDriver?: ArchiveStorageDriver
): Router {
  const router = Router();

  router.use(requireStaffAuth(env, ['admin']));

  router.get('/overview', async (_req, res, next) => {
    try {
      const todayStart = getKolkataDayStartUtc();
      const [
        totalInfluencers,
        approvedCount,
        pendingCount,
        rejectedCount,
        totalVotes,
        votesToday,
        pendingReviewVotes,
        rejectedVotes,
        suspiciousVotes,
        highRiskVotes,
        totalVoterIdentities,
        totalVoterProfiles,
        duplicateVoteAttempts,
        blockedTurnstileAttempts,
        blockedGeoAttempts,
        blockedAnonymizerAttempts,
        activeMediators,
        flaggedRiskCount,
        eventStatus,
        recentActivity,
        recentRegistrations,
        leaderboardSummary,
      ] = await Promise.all([
        Influencer.countDocuments({ deletedAt: null }),
        Influencer.countDocuments({ approvalStatus: 'approved', deletedAt: null }),
        Influencer.countDocuments({ approvalStatus: 'pending', deletedAt: null }),
        Influencer.countDocuments({ approvalStatus: 'rejected', deletedAt: null }),
        Vote.countDocuments({
          deletedAt: null,
          reviewStatus: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
        }),
        Vote.countDocuments({
          deletedAt: null,
          reviewStatus: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
          votedAt: mongoose.trusted({ $gte: todayStart }),
        }),
        Vote.countDocuments({ deletedAt: null, reviewStatus: 'pending_review' }),
        Vote.countDocuments({ deletedAt: null, reviewStatus: 'rejected' }),
        Vote.countDocuments({ deletedAt: null, riskLevel: 'suspicious' }),
        Vote.countDocuments({
          deletedAt: null,
          riskLevel: mongoose.trusted({ $in: ['high_risk', 'critical'] }),
        }),
        VoterIdentity.countDocuments({}),
        VoterProfile.countDocuments({}),
        AuditLog.countDocuments({
          action: mongoose.trusted({
            $in: ['VOTE_REJECTED_DUPLICATE', 'VOTE_REJECTED_CONCURRENT_DUPLICATE'],
          }),
        }),
        AuditLog.countDocuments({ action: 'VOTE_TURNSTILE_FAILED' }),
        AuditLog.countDocuments({
          action: mongoose.trusted({
            $in: ['VOTE_GEO_BLOCKED', 'VOTE_GEO_UNVERIFIED_BLOCKED'],
          }),
        }),
        AuditLog.countDocuments({ action: 'VOTE_ANONYMIZER_BLOCKED' }),
        Mediator.countDocuments({ isActive: true, deletedAt: null }),
        DeviceRiskRecord.countDocuments({ action: 'flag' }),
        getEventStatusSnapshot(env),
        AuditLog.find({}).sort({ createdAt: -1 }).limit(12).lean(),
        Influencer.find({ deletedAt: null })
          .sort({ createdAt: -1 })
          .limit(5)
          .select('fullName awardCategory instagramUrl approvalStatus createdAt')
          .lean(),
        getAuthoritativeAwardLeaderboard(),
      ]);

      const actorMap = await resolveStaffActorsByIds(
        recentActivity
          .map((e) => e.actorId)
          .filter((id): id is string => typeof id === 'string')
      );

      res.json({
        ok: true,
        metrics: {
          totalInfluencers,
          approvedInfluencers: approvedCount,
          pendingRegistrations: pendingCount,
          rejectedRegistrations: rejectedCount,
          totalVotes,
          votesToday,
          pendingReviewVotes,
          rejectedVotes,
          suspiciousVotes,
          highRiskVotes,
          totalVoterIdentities,
          totalVoterProfiles,
          duplicateVoteAttempts,
          blockedTurnstileAttempts,
          blockedGeoAttempts,
          blockedAnonymizerAttempts,
          activeMediators,
          flaggedDeviceRisks: flaggedRiskCount,
        },
        event: eventStatus,
        recentActivity: recentActivity.map((entry) => {
          const actor = entry.actorId ? actorMap.get(entry.actorId) : undefined;
          return {
            id: entry._id.toString(),
            actorId: entry.actorId,
            actorName: actor?.name ?? null,
            actorRole: entry.actorRole,
            action: entry.action,
            outcome: entry.outcome,
            targetType: entry.targetType,
            targetId: entry.targetId,
            createdAt: entry.createdAt.toISOString(),
          };
        }),
        recentRegistrations: recentRegistrations.map((reg) => ({
          id: reg._id.toString(),
          fullName: reg.fullName,
          awardCategory: resolveStoredAwardCategory(reg.awardCategory),
          instagramUrl: reg.instagramUrl,
          approvalStatus: reg.approvalStatus,
          createdAt: reg.createdAt.toISOString(),
        })),
        categorySummary: leaderboardSummary.categories.map((cat) => ({
          category: cat.category,
          participantCount: cat.participantCount,
          approvedCount: cat.approvedCount,
          totalVotes: cat.totalVotes,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/event/pause', async (req, res, next) => {
    try {
      const parsed = pauseSchema.parse(req.body ?? {});
      const updated = await pauseVoting(
        env,
        req.staffUser!.id,
        parsed.reason ?? null,
        req.ipHash ?? null
      );
      res.json({
        ok: true,
        isPaused: updated.isPaused,
        pauseReason: updated.pauseReason,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/event/resume', async (req, res, next) => {
    try {
      const updated = await resumeVoting(
        env,
        req.staffUser!.id,
        req.ipHash ?? null
      );
      res.json({
        ok: true,
        isPaused: updated.isPaused,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/mediators', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
      const searchParam =
        typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const statusParam =
        typeof req.query.status === 'string' ? req.query.status.trim() : '';

      const includeDeleted = req.query.includeDeleted === 'true';
      const filter: Record<string, unknown> = {};
      if (!includeDeleted) {
        filter.deletedAt = null;
      }
      if (statusParam === 'active') {
        filter.isActive = true;
      } else if (statusParam === 'inactive') {
        filter.isActive = false;
      }

      if (searchParam.length > 0) {
        const rx = new RegExp(escapeRegExp(searchParam.slice(0, 80)), 'i');
        filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
      }

      const [mediators, total] = await Promise.all([
        Mediator.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Mediator.countDocuments(filter),
      ]);

      const mediatorIds = mediators.map((m) => m._id);
      const codeStats =
        mediatorIds.length > 0
          ? await RegistrationAccessCode.aggregate<{
              _id: mongoose.Types.ObjectId;
              totalCodes: number;
              redeemedCodes: number;
            }>([
              { $match: { issuedById: { $in: mediatorIds } } },
              {
                $group: {
                  _id: '$issuedById',
                  totalCodes: { $sum: 1 },
                  redeemedCodes: {
                    $sum: { $cond: [{ $eq: ['$status', 'redeemed'] }, 1, 0] },
                  },
                },
              },
            ])
          : [];

      const statsMap = new Map(codeStats.map((s) => [s._id.toString(), s]));

      res.json({
        ok: true,
        items: mediators.map((m) => {
          const stats = statsMap.get(m._id.toString());
          return {
            id: m._id.toString(),
            name: m.name,
            email: m.email,
            phone: m.phone,
            isActive: m.isActive,
            codesGenerated: stats?.totalCodes ?? 0,
            codesRedeemed: stats?.redeemedCodes ?? 0,
            lastLoginAt: m.lastLoginAt ? m.lastLoginAt.toISOString() : null,
            deletedAt: m.deletedAt ? m.deletedAt.toISOString() : null,
            createdAt: m.createdAt.toISOString(),
          };
        }),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/mediators/:id/activity', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid mediator ID.', 400, 'INVALID_ID');
      }

      const mediator = await Mediator.findById(id).lean();
      if (!mediator) {
        throw new AppError('Mediator not found.', 404, 'MEDIATOR_NOT_FOUND');
      }

      const [codes, logs] = await Promise.all([
        RegistrationAccessCode.find({ issuedById: mediator._id })
          .sort({ createdAt: -1 })
          .limit(20)
          .lean(),
        AuditLog.find({ actorId: mediator._id.toString() })
          .sort({ createdAt: -1 })
          .limit(20)
          .lean(),
      ]);

      const now = Date.now();
      res.json({
        ok: true,
        mediator: {
          id: mediator._id.toString(),
          name: mediator.name,
          email: mediator.email,
          phone: mediator.phone,
          isActive: mediator.isActive,
          lastLoginAt: mediator.lastLoginAt
            ? mediator.lastLoginAt.toISOString()
            : null,
          createdAt: mediator.createdAt.toISOString(),
        },
        codes: codes.map((c) => ({
          id: c._id.toString(),
          label: c.label,
          codeLast4: c.codeLast4,
          status:
            c.status === 'active' && c.expiresAt.getTime() <= now
              ? 'expired'
              : c.status,
          expiresAt: c.expiresAt.toISOString(),
          createdAt: c.createdAt.toISOString(),
        })),
        logs: logs.map((l) => ({
          id: l._id.toString(),
          action: l.action,
          outcome: l.outcome,
          targetType: l.targetType,
          targetId: l.targetId,
          createdAt: l.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/mediators', async (req, res, next) => {
    try {
      const parsed = createMediatorSchema.parse(req.body);
      const email = normalizeEmail(parsed.email);
      const exists = await Mediator.exists({ email });
      if (exists) {
        throw new AppError(
          'A mediator with this email already exists.',
          409,
          'MEDIATOR_EXISTS'
        );
      }

      const passwordHash = await hashPassword(parsed.password);
      const created = await Mediator.create({
        name: parsed.name,
        email,
        phone: parsed.phone ? normalizePhone(parsed.phone) : null,
        passwordHash,
        createdByAdminId: new mongoose.Types.ObjectId(req.staffUser!.id),
      });

      await recordAuditLog({
        actorId: req.staffUser!.id,
        actorRole: 'admin',
        action: 'MEDIATOR_CREATED',
        targetType: 'Mediator',
        targetId: created._id.toString(),
        outcome: 'success',
        metadata: { email: created.email },
        ipHash: req.ipHash ?? null,
      });

      res.status(201).json({
        ok: true,
        mediator: {
          id: created._id.toString(),
          name: created.name,
          email: created.email,
          phone: created.phone,
          isActive: created.isActive,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/mediators/:id', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid mediator ID.', 400, 'INVALID_ID');
      }
      const parsed = updateMediatorSchema.parse(req.body);
      const existing = await Mediator.findOne({ _id: id, deletedAt: null });
      if (!existing) {
        throw new AppError('Mediator not found.', 404, 'MEDIATOR_NOT_FOUND');
      }

      const changedFields: string[] = [];
      if (parsed.name !== undefined) {
        existing.name = parsed.name;
        changedFields.push('name');
      }
      if (parsed.email !== undefined) {
        const nextEmail = normalizeEmail(parsed.email);
        if (nextEmail !== existing.email) {
          const emailTaken = await Mediator.exists({ email: nextEmail });
          if (emailTaken) {
            throw new AppError(
              'Another mediator already uses this email.',
              409,
              'MEDIATOR_EXISTS'
            );
          }
          existing.email = nextEmail;
          changedFields.push('email');
        }
      }
      if (parsed.phone !== undefined) {
        existing.phone = parsed.phone ? normalizePhone(parsed.phone) : null;
        changedFields.push('phone');
      }
      if (parsed.password !== undefined) {
        existing.passwordHash = await hashPassword(parsed.password);
        existing.tokenVersion += 1;
        changedFields.push('password');
      }

      await existing.save();

      await recordAuditLog({
        actorId: req.staffUser!.id,
        actorRole: 'admin',
        action: 'MEDIATOR_UPDATED',
        targetType: 'Mediator',
        targetId: existing._id.toString(),
        outcome: 'success',
        metadata: { changedFields },
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        mediator: {
          id: existing._id.toString(),
          name: existing.name,
          email: existing.email,
          phone: existing.phone,
          isActive: existing.isActive,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/mediators/:id/status', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid mediator ID.', 400, 'INVALID_ID');
      }
      const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);

      const updated = await Mediator.findOneAndUpdate(
        { _id: id, deletedAt: null },
        {
          $set: { isActive },
          ...(isActive ? {} : { $inc: { tokenVersion: 1 } }),
        },
        { returnDocument: 'after' }
      );

      if (!updated) {
        throw new AppError('Mediator not found.', 404, 'MEDIATOR_NOT_FOUND');
      }

      await recordAuditLog({
        actorId: req.staffUser!.id,
        actorRole: 'admin',
        action: isActive ? 'MEDIATOR_ACTIVATED' : 'MEDIATOR_DEACTIVATED',
        targetType: 'Mediator',
        targetId: updated._id.toString(),
        outcome: 'success',
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        mediator: {
          id: updated._id.toString(),
          isActive: updated.isActive,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/influencers/:id/approve', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid influencer ID.', 400, 'INVALID_ID');
      }
      const parsed = approveInfluencerSchema.parse(req.body);

      const existing = await Influencer.findOne({ _id: id, deletedAt: null });
      if (!existing) {
        throw new AppError('Influencer not found.', 404, 'INFLUENCER_NOT_FOUND');
      }

      const oldCategory = resolveStoredAwardCategory(existing.awardCategory);
      const nextCategory = parsed?.awardCategory ?? oldCategory;

      existing.approvalStatus = 'approved';
      existing.rejectionReason = null;
      existing.reviewedById = new mongoose.Types.ObjectId(req.staffUser!.id);
      existing.reviewedByRole = 'admin';
      existing.reviewedAt = new Date();
      existing.publicLinkActive = true;
      existing.isActive = true;
      existing.awardCategory = nextCategory;

      const updated = await existing.save();
      invalidatePublicInfluencerCache(updated.slug);

      if (parsed?.awardCategory && parsed.awardCategory !== oldCategory) {
        await recordAuditLog({
          actorId: req.staffUser!.id,
          actorRole: 'admin',
          action: 'INFLUENCER_CATEGORY_CHANGED',
          targetType: 'Influencer',
          targetId: updated._id.toString(),
          outcome: 'success',
          metadata: {
            oldCategory,
            newCategory: parsed.awardCategory,
            approvalStatus: updated.approvalStatus,
            adminId: req.staffUser!.id,
            adminName: req.staffUser!.name,
            adminEmail: req.staffUser!.email,
            changedAt: new Date().toISOString(),
          },
          ipHash: req.ipHash ?? null,
        });
      }

      await recordAuditLog({
        actorId: req.staffUser!.id,
        actorRole: 'admin',
        action: 'INFLUENCER_APPROVED',
        targetType: 'Influencer',
        targetId: updated._id.toString(),
        outcome: 'success',
        metadata: { slug: updated.slug, awardCategory: nextCategory },
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        influencer: {
          id: updated._id.toString(),
          slug: updated.slug,
          awardCategory: resolveStoredAwardCategory(updated.awardCategory),
          approvalStatus: updated.approvalStatus,
          publicLinkActive: updated.publicLinkActive,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/influencers/:id/reject', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid influencer ID.', 400, 'INVALID_ID');
      }
      const parsed = rejectInfluencerSchema.parse(req.body);

      const updated = await Influencer.findOneAndUpdate(
        { _id: id, deletedAt: null },
        {
          $set: {
            approvalStatus: 'rejected',
            rejectionReason: parsed.reason,
            reviewedById: new mongoose.Types.ObjectId(req.staffUser!.id),
            reviewedByRole: 'admin',
            reviewedAt: new Date(),
            publicLinkActive: false,
          },
        },
        { returnDocument: 'after' }
      );

      if (!updated) {
        throw new AppError('Influencer not found.', 404, 'INFLUENCER_NOT_FOUND');
      }

      invalidatePublicInfluencerCache(updated.slug);

      await recordAuditLog({
        actorId: req.staffUser!.id,
        actorRole: 'admin',
        action: 'INFLUENCER_REJECTED',
        targetType: 'Influencer',
        targetId: updated._id.toString(),
        outcome: 'success',
        metadata: { reason: parsed.reason },
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        influencer: {
          id: updated._id.toString(),
          approvalStatus: updated.approvalStatus,
          rejectionReason: updated.rejectionReason,
          publicLinkActive: updated.publicLinkActive,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/influencers/:id', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid influencer ID.', 400, 'INVALID_ID');
      }
      const parsed = updateInfluencerSchema.parse(req.body);

      const existing = await Influencer.findOne({ _id: id, deletedAt: null });
      if (!existing) {
        throw new AppError('Influencer not found.', 404, 'INFLUENCER_NOT_FOUND');
      }

      if (parsed.publicLinkActive === true && existing.approvalStatus !== 'approved') {
        throw new AppError(
          'Cannot activate public voting link before influencer approval.',
          409,
          'INFLUENCER_NOT_APPROVED'
        );
      }

      const changedFields: string[] = [];
      const oldCategory = resolveStoredAwardCategory(existing.awardCategory);

      if (parsed.fullName !== undefined) {
        existing.fullName = parsed.fullName;
        changedFields.push('fullName');
      }
      if (parsed.awardCategory !== undefined) {
        existing.awardCategory = parsed.awardCategory;
        changedFields.push('awardCategory');
      }
      if (parsed.bio !== undefined) {
        existing.bio = parsed.bio;
        changedFields.push('bio');
      }
      if (parsed.instagramUrl !== undefined) {
        try {
          existing.instagramUrl = normalizeInstagramUrl(parsed.instagramUrl);
          changedFields.push('instagramUrl');
        } catch (err) {
          throw new AppError(
            err instanceof Error ? err.message : 'Invalid Instagram URL.',
            400,
            'INVALID_INSTAGRAM_URL'
          );
        }
      }
      if (parsed.email !== undefined) {
        existing.email = normalizeEmail(parsed.email);
        changedFields.push('email');
      }
      if (parsed.phone !== undefined) {
        existing.phone = normalizePhone(parsed.phone);
        changedFields.push('phone');
      }
      if (parsed.isActive !== undefined) {
        existing.isActive = parsed.isActive;
        changedFields.push('isActive');
      }
      if (parsed.publicLinkActive !== undefined) {
        existing.publicLinkActive = parsed.publicLinkActive;
        changedFields.push('publicLinkActive');
      }

      await existing.save();
      invalidatePublicInfluencerCache(existing.slug);

      if (parsed.awardCategory !== undefined && parsed.awardCategory !== oldCategory) {
        await recordAuditLog({
          actorId: req.staffUser!.id,
          actorRole: 'admin',
          action: 'INFLUENCER_CATEGORY_CHANGED',
          targetType: 'Influencer',
          targetId: existing._id.toString(),
          outcome: 'success',
          metadata: {
            oldCategory,
            newCategory: parsed.awardCategory,
            approvalStatus: existing.approvalStatus,
            adminId: req.staffUser!.id,
            adminName: req.staffUser!.name,
            adminEmail: req.staffUser!.email,
            changedAt: new Date().toISOString(),
          },
          ipHash: req.ipHash ?? null,
        });
      }

      await recordAuditLog({
        actorId: req.staffUser!.id,
        actorRole: 'admin',
        action: 'INFLUENCER_UPDATED',
        targetType: 'Influencer',
        targetId: existing._id.toString(),
        outcome: 'success',
        metadata: { changedFields },
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        influencer: {
          id: existing._id.toString(),
          fullName: existing.fullName,
          awardCategory: resolveStoredAwardCategory(existing.awardCategory),
          bio: existing.bio,
          instagramUrl: existing.instagramUrl,
          email: existing.email,
          phone: existing.phone,
          isActive: existing.isActive,
          publicLinkActive: existing.publicLinkActive,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/audit-logs', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));
      const actorRoleParam =
        typeof req.query.actorRole === 'string' &&
        ['admin', 'mediator', 'creator', 'voter', 'system'].includes(req.query.actorRole)
          ? req.query.actorRole
          : undefined;
      const outcomeParam =
        typeof req.query.outcome === 'string' &&
        ['success', 'failure', 'blocked', 'flagged'].includes(req.query.outcome)
          ? req.query.outcome
          : undefined;
      const actionParam =
        typeof req.query.action === 'string' ? req.query.action.trim() : '';
      const searchParam =
        typeof req.query.search === 'string' ? req.query.search.trim() : '';

      const filter: Record<string, unknown> = {};
      if (actorRoleParam) filter.actorRole = actorRoleParam;
      if (outcomeParam) filter.outcome = outcomeParam;
      if (actionParam.length > 0) {
        filter.action = new RegExp(escapeRegExp(actionParam.slice(0, 80)), 'i');
      }
      if (searchParam.length > 0) {
        const rx = new RegExp(escapeRegExp(searchParam.slice(0, 80)), 'i');
        filter.$or = [
          { action: rx },
          { targetType: rx },
          { targetId: rx },
          { actorId: rx },
        ];
      }

      const [items, total] = await Promise.all([
        AuditLog.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        AuditLog.countDocuments(filter),
      ]);

      const actorMap = await resolveStaffActorsByIds(
        items
          .map((e) => e.actorId)
          .filter((id): id is string => typeof id === 'string')
      );

      res.json({
        ok: true,
        items: items.map((entry) => {
          const actor = entry.actorId ? actorMap.get(entry.actorId) : undefined;
          return {
            id: entry._id.toString(),
            actorId: entry.actorId,
            actorName: actor?.name ?? null,
            actorEmail: actor?.email ?? null,
            actorRole: entry.actorRole,
            action: entry.action,
            targetType: entry.targetType,
            targetId: entry.targetId,
            outcome: entry.outcome,
            metadata: entry.metadata,
            createdAt: entry.createdAt.toISOString(),
          };
        }),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/device-risks', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));
      const actionParam =
        typeof req.query.action === 'string' ? req.query.action.trim() : 'all';
      const riskLevelParam =
        typeof req.query.riskLevel === 'string' ? req.query.riskLevel.trim() : 'all';
      const reviewStatusParam =
        typeof req.query.reviewStatus === 'string'
          ? req.query.reviewStatus.trim()
          : 'all';

      const andClauses: Record<string, unknown>[] = [];
      if (actionParam === 'flag' || actionParam === 'allow') {
        andClauses.push({ action: actionParam });
      }

      if (riskLevelParam !== 'all' && riskLevelParam.length > 0) {
        const requestedLevels = riskLevelParam
          .split(',')
          .map((s) => s.trim())
          .filter((s) =>
            ['normal', 'suspicious', 'high_risk', 'critical'].includes(s)
          );
        if (requestedLevels.length > 0) {
          if (requestedLevels.includes('normal')) {
            andClauses.push({
              $or: [
                { riskLevel: mongoose.trusted({ $in: requestedLevels }) },
                { riskLevel: mongoose.trusted({ $exists: false }) },
              ],
            });
          } else {
            andClauses.push({
              riskLevel: mongoose.trusted({ $in: requestedLevels }),
            });
          }
        }
      }

      if (reviewStatusParam === 'reviewed') {
        andClauses.push({
          reviewStatus: mongoose.trusted({ $in: ['approved', 'rejected'] }),
        });
      } else if (
        ['not_required', 'pending_review', 'approved', 'rejected'].includes(
          reviewStatusParam
        )
      ) {
        andClauses.push({ reviewStatus: reviewStatusParam });
      }

      const filter: Record<string, unknown> =
        andClauses.length > 0 ? { $and: andClauses } : {};

      const [items, total] = await Promise.all([
        DeviceRiskRecord.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        DeviceRiskRecord.countDocuments(filter),
      ]);

      const influencerIds = Array.from(
        new Set(
          items
            .map((r) => r.influencerId)
            .filter((id): id is mongoose.Types.ObjectId => Boolean(id))
            .map((id) => id.toString())
        )
      ).map((id) => new mongoose.Types.ObjectId(id));

      const influencers =
        influencerIds.length > 0
          ? await Influencer.find({ _id: mongoose.trusted({ $in: influencerIds }) })
              .select('fullName slug')
              .lean()
          : [];
      const influencerMap = new Map(
        influencers.map((inf) => [inf._id.toString(), inf])
      );

      res.json({
        ok: true,
        items: items.map((r) => {
          const inf = r.influencerId
            ? influencerMap.get(r.influencerId.toString())
            : undefined;
          return {
            id: r._id.toString(),
            riskScore: r.riskScore,
            riskLevel: r.riskLevel ?? 'normal',
            riskSignals: r.riskSignals,
            action: r.action,
            reviewStatus: r.reviewStatus ?? 'not_required',
            ipHashPrefix: r.ipHash ? `${r.ipHash.slice(0, 12)}...` : null,
            installHashPrefix: r.installIdHash
              ? `${r.installIdHash.slice(0, 12)}...`
              : null,
            ipDistinctAccounts24h: r.ipDistinctAccounts24h ?? 1,
            ipDistinctAccountsLifetime: r.ipDistinctAccountsLifetime ?? 1,
            installDistinctAccounts24h: r.installDistinctAccounts24h ?? 1,
            geoCountryCode: r.geoCountryCode ?? null,
            geoDecision: r.geoDecision ?? null,
            anonymizerDecision: r.anonymizerDecision ?? null,
            geoCheckedAt: r.geoCheckedAt ? r.geoCheckedAt.toISOString() : null,
            influencerId: r.influencerId?.toString() ?? null,
            influencerName: inf?.fullName ?? null,
            createdAt: r.createdAt.toISOString(),
          };
        }),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Voter & Vote Management
  router.get('/votes', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));
      const includeDeleted = req.query.includeDeleted === 'true';
      const searchParam =
        typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const influencerIdParam =
        typeof req.query.influencerId === 'string' ? req.query.influencerId.trim() : '';
      const dateFromParam =
        typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const dateToParam =
        typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
      const riskLevelParam =
        typeof req.query.riskLevel === 'string' ? req.query.riskLevel.trim() : 'all';
      const reviewStatusParam =
        typeof req.query.reviewStatus === 'string'
          ? req.query.reviewStatus.trim()
          : 'all';

      const andClauses: Record<string, unknown>[] = [];
      if (!includeDeleted) {
        andClauses.push({ deletedAt: null });
      }

      if (influencerIdParam && mongoose.isValidObjectId(influencerIdParam)) {
        andClauses.push({
          influencerId: new mongoose.Types.ObjectId(influencerIdParam),
        });
      }

      if (dateFromParam || dateToParam) {
        const range: Record<string, Date> = {};
        if (dateFromParam) {
          const from = new Date(dateFromParam);
          if (!Number.isNaN(from.getTime())) range.$gte = from;
        }
        if (dateToParam) {
          const to = new Date(dateToParam);
          if (!Number.isNaN(to.getTime())) range.$lte = to;
        }
        if (Object.keys(range).length > 0) {
          andClauses.push({ votedAt: mongoose.trusted(range) });
        }
      }

      if (riskLevelParam !== 'all' && riskLevelParam.length > 0) {
        const requestedLevels = riskLevelParam
          .split(',')
          .map((s) => s.trim())
          .filter((s) =>
            ['normal', 'suspicious', 'high_risk', 'critical'].includes(s)
          );
        if (requestedLevels.length > 0) {
          if (requestedLevels.includes('normal')) {
            andClauses.push({
              $or: [
                { riskLevel: mongoose.trusted({ $in: requestedLevels }) },
                { riskLevel: mongoose.trusted({ $exists: false }) },
              ],
            });
          } else {
            andClauses.push({
              riskLevel: mongoose.trusted({ $in: requestedLevels }),
            });
          }
        }
      }

      if (reviewStatusParam === 'pending_review') {
        andClauses.push({ reviewStatus: 'pending_review' });
      } else if (reviewStatusParam === 'reviewed') {
        andClauses.push({ reviewedAt: mongoose.trusted({ $ne: null }) });
      } else if (reviewStatusParam === 'approved') {
        andClauses.push({
          $or: [
            { reviewStatus: 'approved' },
            { reviewStatus: mongoose.trusted({ $exists: false }) },
          ],
        });
      } else if (reviewStatusParam === 'rejected') {
        andClauses.push({ reviewStatus: 'rejected' });
      }

      if (searchParam.length > 0) {
        if (mongoose.isValidObjectId(searchParam)) {
          const objId = new mongoose.Types.ObjectId(searchParam);
          andClauses.push({ $or: [{ _id: objId }, { voterIdentityId: objId }] });
        } else {
          const rx = new RegExp(escapeRegExp(searchParam.slice(0, 80)), 'i');
          const matchedSubHashes = await findMatchingProfileSubHashesBySearch(
            env,
            searchParam.slice(0, 80)
          );
          const searchBranches: Record<string, unknown>[] = [
            { voterName: rx },
            { voterEmail: rx },
            { influencerNameSnapshot: rx },
          ];
          if (matchedSubHashes.length > 0) {
            searchBranches.push({
              googleSubHash: mongoose.trusted({ $in: matchedSubHashes }),
            });
          }
          andClauses.push({
            $or: searchBranches,
          });
        }
      }

      const filter: Record<string, unknown> =
        andClauses.length > 0 ? { $and: andClauses } : {};

      const [
        items,
        total,
        duplicateAttemptCount,
        participantSummary,
        pendingReviewCount,
        suspiciousCount,
        highRiskCount,
        reviewedCount,
      ] = await Promise.all([
        Vote.find(filter)
          .sort({ votedAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Vote.countDocuments(filter),
        AuditLog.countDocuments({
          action: mongoose.trusted({
            $in: ['VOTE_REJECTED_DUPLICATE', 'VOTE_REJECTED_CONCURRENT_DUPLICATE'],
          }),
        }),
        Vote.aggregate<{
          _id: mongoose.Types.ObjectId;
          influencerName: string;
          voteCount: number;
          latestVoteAt: Date;
        }>([
          {
            $match: {
              deletedAt: null,
              reviewStatus: mongoose.trusted({ $nin: ['pending_review', 'rejected'] }),
            },
          },
          {
            $group: {
              _id: '$influencerId',
              influencerName: { $first: '$influencerNameSnapshot' },
              voteCount: { $sum: 1 },
              latestVoteAt: { $max: '$votedAt' },
            },
          },
          { $sort: { voteCount: -1 } },
          { $limit: 50 },
        ]),
        Vote.countDocuments({ deletedAt: null, reviewStatus: 'pending_review' }),
        Vote.countDocuments({ deletedAt: null, riskLevel: 'suspicious' }),
        Vote.countDocuments({
          deletedAt: null,
          riskLevel: mongoose.trusted({ $in: ['high_risk', 'critical'] }),
        }),
        Vote.countDocuments({
          deletedAt: null,
          reviewedAt: mongoose.trusted({ $ne: null }),
        }),
      ]);

      const reviewerMap = await resolveStaffActorsByIds(
        items
          .map((v) => v.reviewedByAdminId?.toString())
          .filter((id): id is string => typeof id === 'string')
      );

      const summaryIds = participantSummary.map((p) => p._id);
      const summaryInfluencers =
        summaryIds.length > 0
          ? await Influencer.find({
              _id: mongoose.trusted({ $in: summaryIds }),
            })
              .select('awardCategory')
              .lean()
          : [];
      const summaryCategoryMap = new Map(
        summaryInfluencers.map((inf) => [
          inf._id.toString(),
          resolveStoredAwardCategory(inf.awardCategory),
        ])
      );

      const pageSubHashes = Array.from(
        new Set(items.map((v) => v.googleSubHash).filter(Boolean))
      );
      const profileDocs =
        pageSubHashes.length > 0
          ? await VoterProfile.find({
              googleSubHash: mongoose.trusted({ $in: pageSubHashes }),
            }).lean()
          : [];
      const profileMap = new Map<
        string,
        ReturnType<typeof decryptVoterProfileDoc>
      >();
      for (const pDoc of profileDocs) {
        try {
          profileMap.set(pDoc.googleSubHash, decryptVoterProfileDoc(env, pDoc));
        } catch {
          // Leave missing/corrupted profile unset cleanly without crashing page
        }
      }

      res.json({
        ok: true,
        items: items.map((v) => {
          const reviewer = v.reviewedByAdminId
            ? reviewerMap.get(v.reviewedByAdminId.toString())
            : undefined;
          const voterProfile = profileMap.get(v.googleSubHash) ?? null;
          return {
            id: v._id.toString(),
            voterIdentityId: v.voterIdentityId.toString(),
            voterName: voterProfile?.fullName ?? v.voterName,
            voterEmail: voterProfile?.verifiedEmail ?? v.voterEmail,
            voterAge: voterProfile?.age ?? null,
            voterPhone: voterProfile?.phone ?? null,
            voterAddress: voterProfile?.residentialAddress ?? null,
            voterProfileSubmittedAt: voterProfile
              ? voterProfile.submittedAt.toISOString()
              : null,
            influencerId: v.influencerId.toString(),
            influencerName: v.influencerNameSnapshot,
            reviewStatus: v.reviewStatus ?? 'approved',
            riskLevel: v.riskLevel ?? 'normal',
            riskScore: v.riskScore ?? 0,
            riskSignals: v.riskSignals ?? [],
            ipHashPrefix: v.ipHash ? `${v.ipHash.slice(0, 12)}...` : null,
            installHashPrefix: v.installIdHash
              ? `${v.installIdHash.slice(0, 12)}...`
              : null,
            ipDistinctAccounts24h: v.ipDistinctAccounts24h ?? 1,
            ipDistinctAccountsLifetime: v.ipDistinctAccountsLifetime ?? 1,
            installDistinctAccounts24h: v.installDistinctAccounts24h ?? 1,
            geoCountryCode: v.geoCountryCode ?? null,
            geoDecision: v.geoDecision ?? null,
            anonymizerDecision: v.anonymizerDecision ?? null,
            geoCheckedAt: v.geoCheckedAt ? v.geoCheckedAt.toISOString() : null,
            reviewedAt: v.reviewedAt ? v.reviewedAt.toISOString() : null,
            reviewedByName: reviewer?.name ?? null,
            reviewReason: v.reviewReason ?? null,
            exportBatchId: v.exportBatchId ? v.exportBatchId.toString() : null,
            votedAt: v.votedAt.toISOString(),
            deletedAt: v.deletedAt ? v.deletedAt.toISOString() : null,
          };
        }),
        duplicateAttemptCount,
        reviewCounts: {
          pendingReview: pendingReviewCount,
          suspicious: suspiciousCount,
          highRisk: highRiskCount,
          reviewed: reviewedCount,
        },
        participantSummary: participantSummary.map((p) => ({
          influencerId: p._id.toString(),
          influencerName: p.influencerName,
          awardCategory: summaryCategoryMap.get(p._id.toString()) ?? 'Unassigned',
          voteCount: p.voteCount,
          latestVoteAt: p.latestVoteAt.toISOString(),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/votes/:id/review', async (req, res, next) => {
    try {
      const parsed = reviewVoteSchema.parse(req.body ?? {});
      const updated = await reviewVoteDecision({
        voteId: String(req.params.id ?? ''),
        decision: parsed.decision,
        expectedStatus: parsed.expectedStatus,
        adminId: req.staffUser!.id,
        reason: parsed.reason,
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        vote: updated,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/votes/reconcile', async (req, res, next) => {
    try {
      const parsed = reconcileVotesSchema.parse(req.body ?? {});
      const report = await reconcileInfluencerVoteCounts({
        dryRun: parsed?.dryRun ?? true,
        adminId: req.staffUser!.id,
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        reconciliation: report,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/voter-identities', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));

      const [items, total] = await Promise.all([
        VoterIdentity.find({})
          .sort({ votedAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        VoterIdentity.countDocuments({}),
      ]);

      res.json({
        ok: true,
        items: items.map((idDoc) => ({
          id: idDoc._id.toString(),
          protectedSubPrefix: `${idDoc.googleSubHash.slice(0, 12)}...`,
          hasVoted: idDoc.hasVoted,
          voteId: idDoc.voteId.toString(),
          deviceRiskScore: idDoc.deviceRiskScore,
          votedAt: idDoc.votedAt.toISOString(),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/voter-profiles', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));
      const searchParam =
        typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const voteStatusParam =
        typeof req.query.voteStatus === 'string'
          ? req.query.voteStatus.trim()
          : 'all';

      const allProfiles = await VoterProfile.find({})
        .sort({ submittedAt: -1 })
        .lean();

      const subHashes = allProfiles.map((p) => p.googleSubHash);
      const linkedVotes =
        subHashes.length > 0
          ? await Vote.find({
              googleSubHash: mongoose.trusted({ $in: subHashes }),
            }).lean()
          : [];
      const voteBySubHash = new Map(
        linkedVotes.map((v) => [v.googleSubHash, v])
      );

      const needle = searchParam.toLowerCase();
      const digitsNeedle = needle.replace(/\D/g, '');

      const filteredRows = [];
      for (const pDoc of allProfiles) {
        let decrypted;
        try {
          decrypted = decryptVoterProfileDoc(env, pDoc);
        } catch {
          continue;
        }

        if (needle.length > 0) {
          const phoneDigits = decrypted.phone.replace(/\D/g, '');
          const textHit =
            decrypted.fullName.toLowerCase().includes(needle) ||
            decrypted.verifiedEmail.toLowerCase().includes(needle) ||
            decrypted.phone.toLowerCase().includes(needle);
          const phoneHit =
            digitsNeedle.length >= 3 && phoneDigits.includes(digitsNeedle);
          if (!textHit && !phoneHit) {
            continue;
          }
        }

        const linkedVote = voteBySubHash.get(pDoc.googleSubHash) ?? null;
        const derivedReviewStatus = linkedVote
          ? linkedVote.reviewStatus ?? 'approved'
          : null;
        const derivedVoteStatus = !linkedVote
          ? 'not_voted'
          : linkedVote.deletedAt
            ? 'archived'
            : (derivedReviewStatus ?? 'approved');

        if (voteStatusParam !== 'all') {
          if (voteStatusParam === 'voted' && !linkedVote) continue;
          if (voteStatusParam === 'not_voted' && linkedVote) continue;
          if (
            (voteStatusParam === 'approved' ||
              voteStatusParam === 'pending_review' ||
              voteStatusParam === 'rejected') &&
            derivedVoteStatus !== voteStatusParam
          ) {
            continue;
          }
        }

        filteredRows.push({
          id: decrypted.id,
          fullName: decrypted.fullName,
          verifiedEmail: decrypted.verifiedEmail,
          age: decrypted.age,
          phone: decrypted.phone,
          residentialAddress: decrypted.residentialAddress,
          submittedAt: decrypted.submittedAt.toISOString(),
          geoCountryCode:
            linkedVote?.geoCountryCode ?? decrypted.geoCountryCode ?? null,
          geoDecision: linkedVote?.geoDecision ?? decrypted.geoDecision ?? null,
          anonymizerDecision:
            linkedVote?.anonymizerDecision ?? decrypted.anonymizerDecision ?? null,
          geoCheckedAt: (linkedVote?.geoCheckedAt ?? decrypted.geoCheckedAt)
            ? (linkedVote?.geoCheckedAt ?? decrypted.geoCheckedAt)!.toISOString()
            : null,
          hasVoted: Boolean(linkedVote),
          voteId: linkedVote ? linkedVote._id.toString() : null,
          voteStatus: derivedVoteStatus,
          reviewStatus: derivedReviewStatus,
          riskLevel: linkedVote?.riskLevel ?? null,
          influencerName: linkedVote?.influencerNameSnapshot ?? null,
          votedAt: linkedVote ? linkedVote.votedAt.toISOString() : null,
        });
      }

      const total = filteredRows.length;
      const start = (page - 1) * limit;
      const pageItems = filteredRows.slice(start, start + limit);

      res.json({
        ok: true,
        items: pageItems,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Authoritative Awards & Winners Leaderboard (MongoDB Influencer.awardCategory only)
  router.get('/awards/leaderboard', async (req, res, next) => {
    try {
      const categoryQuerySchema = z
        .enum(['all', ...ALL_PARTICIPANT_CATEGORIES])
        .optional();
      const rawCat =
        typeof req.query.category === 'string' && req.query.category.trim().length > 0
          ? req.query.category.trim()
          : undefined;
      const selected = categoryQuerySchema.parse(rawCat);
      const filterCat = selected && selected !== 'all' ? selected : undefined;

      const [leaderboard, event] = await Promise.all([
        getAuthoritativeAwardLeaderboard(filterCat),
        getEventStatusSnapshot(env),
      ]);

      res.json({
        ok: true,
        event: {
          eventName: event.eventName,
          votingStatus: event.votingStatus,
          timezone: event.timezone,
          startAt: event.startAt,
          endAt: event.endAt,
        },
        ...leaderboard,
      });
    } catch (err) {
      next(err);
    }
  });

  // Streaming Exports & Batch Archival
  router.get('/exports/download', async (req, res, next) => {
    try {
      const datasetSchema = z.enum([
        'participants',
        'voters',
        'voter_profiles',
        'votes',
        'mediators',
        'codes',
        'audit_logs',
        'device_risks',
        'leaderboard',
        'complete_report',
      ]);
      const formatSchema = z.enum(['csv', 'xlsx']).default('csv');

      const dataset = datasetSchema.parse(req.query.dataset);
      const format = formatSchema.parse(req.query.format ?? 'csv');
      const includeDeleted = req.query.includeDeleted === 'true';

      await streamDirectDatasetExport({
        dataset,
        format,
        includeDeleted,
        adminId: req.staffUser!.id,
        ipHash: req.ipHash ?? null,
        res,
        env,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/exports/batches', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));

      const [items, total, unexportedVotes, exportedVotes] = await Promise.all([
        ExportBatch.find({})
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        ExportBatch.countDocuments({}),
        Vote.countDocuments({ exportBatchId: null, deletedAt: null }),
        Vote.countDocuments({
          exportBatchId: mongoose.trusted({ $ne: null }),
          deletedAt: null,
        }),
      ]);

      res.json({
        ok: true,
        summary: {
          unexportedVotes,
          exportedVotes,
          archiveStorageConfigured:
            Boolean(archiveStorageDriver?.isDurable) || env.archiveStorageConfigured,
          archiveStorageMode:
            archiveStorageDriver?.mode ??
            (env.archiveStorageConfigured ? 'r2-s3' : 'local-ephemeral'),
        },
        items: items.map((b) => ({
          id: b._id.toString(),
          batchCode: b.batchCode,
          format: b.format,
          reportType: b.reportType,
          recordCount: b.recordCount,
          batchSizeLimit: b.batchSizeLimit,
          status: b.status,
          verificationStatus: b.verificationStatus,
          archiveStatus: b.archiveStatus,
          archiveLocation: b.archiveLocation,
          fileChecksumSha256: b.fileChecksumSha256,
          startVotedAt: b.startVotedAt ? b.startVotedAt.toISOString() : null,
          endVotedAt: b.endVotedAt ? b.endVotedAt.toISOString() : null,
          createdAt: b.createdAt.toISOString(),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/exports/batches', async (req, res, next) => {
    try {
      const parsed = createBatchSchema.parse(req.body ?? {});
      const batch = await createVoteArchiveBatch({
        env,
        adminId: req.staffUser!.id,
        format: parsed.format,
        batchSizeLimit: parsed.batchSizeLimit,
        ipHash: req.ipHash ?? null,
        ...(archiveStorageDriver ? { storageDriver: archiveStorageDriver } : {}),
      });

      res.status(201).json({
        ok: true,
        batch: {
          id: batch._id.toString(),
          batchCode: batch.batchCode,
          format: batch.format,
          recordCount: batch.recordCount,
          status: batch.status,
          verificationStatus: batch.verificationStatus,
          archiveStatus: batch.archiveStatus,
          archiveLocation: batch.archiveLocation,
          fileChecksumSha256: batch.fileChecksumSha256,
          createdAt: batch.createdAt.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/exports/batches/:id/download', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      await streamArchiveBatchDownload(env, id, res, archiveStorageDriver);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/exports/batches/:id/verify', async (req, res, next) => {
    try {
      const result = await verifyArchiveBatchFile(
        env,
        String(req.params.id ?? ''),
        archiveStorageDriver
      );
      res.json({ ok: true, batch: result });
    } catch (err) {
      next(err);
    }
  });

  // Safe Two-Step Deletion Controls (VoterIdentity Permanently Protected)
  router.post('/deletions/preview', async (req, res, next) => {
    try {
      const parsed = deletionPreviewSchema.parse(req.body);
      const filterPayload = parsed.filter
        ? {
            ...(parsed.filter.ids ? { ids: parsed.filter.ids } : {}),
            ...(parsed.filter.approvalStatus
              ? { approvalStatus: parsed.filter.approvalStatus }
              : {}),
            ...(parsed.filter.status ? { status: parsed.filter.status } : {}),
            ...(parsed.filter.beforeDate
              ? { beforeDate: parsed.filter.beforeDate }
              : {}),
          }
        : undefined;
      const preview = await previewDeletion({
        resource: parsed.resource,
        mode: parsed.mode,
        ...(filterPayload ? { filter: filterPayload } : {}),
      });
      res.json({ ok: true, preview });
    } catch (err) {
      next(err);
    }
  });

  router.post('/deletions/execute', async (req, res, next) => {
    try {
      const parsed = deletionExecuteSchema.parse(req.body);
      const filterPayload = parsed.filter
        ? {
            ...(parsed.filter.ids ? { ids: parsed.filter.ids } : {}),
            ...(parsed.filter.approvalStatus
              ? { approvalStatus: parsed.filter.approvalStatus }
              : {}),
            ...(parsed.filter.status ? { status: parsed.filter.status } : {}),
            ...(parsed.filter.beforeDate
              ? { beforeDate: parsed.filter.beforeDate }
              : {}),
          }
        : undefined;
      const result = await executeDeletion({
        resource: parsed.resource,
        mode: parsed.mode,
        confirmCount: parsed.confirmCount,
        permanentConfirm: parsed.permanentConfirm,
        reason: parsed.reason,
        adminId: req.staffUser!.id,
        ipHash: req.ipHash ?? null,
        ...(filterPayload ? { filter: filterPayload } : {}),
      });
      res.json({ ok: true, result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
