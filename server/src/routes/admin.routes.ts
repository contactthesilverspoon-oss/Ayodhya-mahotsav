import mongoose from 'mongoose';
import { Router } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import { requireStaffAuth } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { AuditLog } from '../models/AuditLog.js';
import { DeviceRiskRecord } from '../models/DeviceRiskRecord.js';
import { Influencer } from '../models/Influencer.js';
import { Mediator } from '../models/Mediator.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import { Vote } from '../models/Vote.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  getEventStatusSnapshot,
  pauseVoting,
  resumeVoting,
} from '../services/event.service.js';
import { resolveStaffActorsByIds } from '../services/staffLookup.service.js';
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

const rejectInfluencerSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

const updateInfluencerSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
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

export function createAdminRouter(env: AppEnv): Router {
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
        activeMediators,
        flaggedRiskCount,
        eventStatus,
        recentActivity,
        recentRegistrations,
      ] = await Promise.all([
        Influencer.countDocuments({}),
        Influencer.countDocuments({ approvalStatus: 'approved' }),
        Influencer.countDocuments({ approvalStatus: 'pending' }),
        Influencer.countDocuments({ approvalStatus: 'rejected' }),
        Vote.countDocuments({}),
        Vote.countDocuments({ votedAt: mongoose.trusted({ $gte: todayStart }) }),
        Mediator.countDocuments({ isActive: true }),
        DeviceRiskRecord.countDocuments({ action: 'flag' }),
        getEventStatusSnapshot(env),
        AuditLog.find({}).sort({ createdAt: -1 }).limit(12).lean(),
        Influencer.find({})
          .sort({ createdAt: -1 })
          .limit(5)
          .select('fullName instagramUrl approvalStatus createdAt')
          .lean(),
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
          instagramUrl: reg.instagramUrl,
          approvalStatus: reg.approvalStatus,
          createdAt: reg.createdAt.toISOString(),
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

      const filter: Record<string, unknown> = {};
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

  router.patch('/mediators/:id/status', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid mediator ID.', 400, 'INVALID_ID');
      }
      const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);

      const updated = await Mediator.findByIdAndUpdate(
        id,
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

      const updated = await Influencer.findByIdAndUpdate(
        id,
        {
          $set: {
            approvalStatus: 'approved',
            rejectionReason: null,
            reviewedById: new mongoose.Types.ObjectId(req.staffUser!.id),
            reviewedByRole: 'admin',
            reviewedAt: new Date(),
            publicLinkActive: true,
            isActive: true,
          },
        },
        { returnDocument: 'after' }
      );

      if (!updated) {
        throw new AppError('Influencer not found.', 404, 'INFLUENCER_NOT_FOUND');
      }

      await recordAuditLog({
        actorId: req.staffUser!.id,
        actorRole: 'admin',
        action: 'INFLUENCER_APPROVED',
        targetType: 'Influencer',
        targetId: updated._id.toString(),
        outcome: 'success',
        metadata: { slug: updated.slug },
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        influencer: {
          id: updated._id.toString(),
          slug: updated.slug,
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

      const updated = await Influencer.findByIdAndUpdate(
        id,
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

      const existing = await Influencer.findById(id);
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

      if (parsed.fullName !== undefined) {
        existing.fullName = parsed.fullName;
        changedFields.push('fullName');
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

      const filter: Record<string, unknown> = {};
      if (actionParam === 'flag' || actionParam === 'allow') {
        filter.action = actionParam;
      }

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
            riskSignals: r.riskSignals,
            action: r.action,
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

  return router;
}
