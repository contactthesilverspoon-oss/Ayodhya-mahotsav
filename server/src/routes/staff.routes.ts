import mongoose from 'mongoose';
import { Router } from 'express';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import {
  ALL_PARTICIPANT_CATEGORIES,
  UNASSIGNED_AWARD_CATEGORY,
  resolveStoredAwardCategory,
} from '../constants/awards.js';
import { requireStaffAuth } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { Influencer } from '../models/Influencer.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import { createAccessCode, revokeAccessCode } from '../services/accessCode.service.js';
import { resolveStaffActorsByIds } from '../services/staffLookup.service.js';
import { escapeRegExp } from '../utils/sanitize.js';

const createCodeSchema = z.object({
  label: z.string().trim().min(2).max(140),
  expiresInHours: z.coerce.number().min(1).max(24 * 60).default(72),
  notes: z.string().trim().max(500).optional(),
});

export function createStaffRouter(env: AppEnv): Router {
  const router = Router();

  router.use(requireStaffAuth(env, ['admin', 'mediator']));

  router.post('/codes', async (req, res, next) => {
    try {
      const parsed = createCodeSchema.parse(req.body);
      const expiresAt = new Date(Date.now() + parsed.expiresInHours * 60 * 60 * 1000);
      const staff = req.staffUser!;

      const result = await createAccessCode({
        env,
        label: parsed.label,
        expiresAt,
        notes: parsed.notes,
        issuedById: staff.id,
        issuedByRole: staff.role,
        ipHash: req.ipHash ?? null,
      });

      res.status(201).json({
        ok: true,
        plainCode: result.plainCode,
        code: {
          ...result.code,
          issuedByName: staff.name,
          issuedByEmail: staff.email,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/codes', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
      const now = new Date();
      const statusParam =
        typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const searchParam =
        typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const issuedByIdParam =
        typeof req.query.issuedById === 'string' ? req.query.issuedById.trim() : '';

      const includeDeleted =
        req.staffUser?.role === 'admin' && req.query.includeDeleted === 'true';

      const filter: Record<string, unknown> = {};
      if (!includeDeleted) {
        filter.deletedAt = null;
      }

      if (statusParam === 'active') {
        filter.status = 'active';
        filter.expiresAt = mongoose.trusted({ $gt: now });
      } else if (statusParam === 'expired') {
        filter.status = 'active';
        filter.expiresAt = mongoose.trusted({ $lte: now });
      } else if (statusParam === 'redeemed' || statusParam === 'revoked') {
        filter.status = statusParam;
      }

      if (issuedByIdParam && mongoose.isValidObjectId(issuedByIdParam)) {
        filter.issuedById = new mongoose.Types.ObjectId(issuedByIdParam);
      }

      if (searchParam.length > 0) {
        const rx = new RegExp(escapeRegExp(searchParam.slice(0, 80)), 'i');
        filter.$or = [{ label: rx }, { codeLast4: rx }, { notes: rx }];
      }

      const [items, total] = await Promise.all([
        RegistrationAccessCode.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        RegistrationAccessCode.countDocuments(filter),
      ]);

      const actorMap = await resolveStaffActorsByIds(
        items.map((item) => item.issuedById.toString())
      );

      res.json({
        ok: true,
        items: items.map((item) => {
          const issuer = actorMap.get(item.issuedById.toString());
          return {
            id: item._id.toString(),
            label: item.label,
            codeLast4: item.codeLast4,
            status:
              item.status === 'active' && item.expiresAt.getTime() <= now.getTime()
                ? 'expired'
                : item.status,
            issuedById: item.issuedById.toString(),
            issuedByRole: item.issuedByRole,
            issuedByName: issuer?.name ?? null,
            issuedByEmail: issuer?.email ?? null,
            expiresAt: item.expiresAt.toISOString(),
            redeemedAt: item.redeemedAt ? item.redeemedAt.toISOString() : null,
            revokedAt: item.revokedAt ? item.revokedAt.toISOString() : null,
            notes: item.notes,
            deletedAt: item.deletedAt ? item.deletedAt.toISOString() : null,
            createdAt: item.createdAt.toISOString(),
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

  router.patch('/codes/:id/revoke', async (req, res, next) => {
    try {
      const staff = req.staffUser!;
      const updated = await revokeAccessCode({
        codeId: String(req.params.id ?? ''),
        actorId: staff.id,
        actorRole: staff.role,
        ipHash: req.ipHash ?? null,
      });

      res.json({
        ok: true,
        code: {
          id: updated._id.toString(),
          status: updated.status,
          revokedAt: updated.revokedAt?.toISOString() ?? null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/influencers', async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
      const status =
        typeof req.query.status === 'string' &&
        ['pending', 'approved', 'rejected'].includes(req.query.status)
          ? req.query.status
          : undefined;
      const categoryParam =
        typeof req.query.category === 'string' ? req.query.category.trim() : '';
      const searchParam =
        typeof req.query.search === 'string' ? req.query.search.trim() : '';

      const includeDeleted =
        req.staffUser?.role === 'admin' && req.query.includeDeleted === 'true';

      const filter: Record<string, unknown> = {};
      if (!includeDeleted) {
        filter.deletedAt = null;
      }
      if (status) {
        filter.approvalStatus = status;
      }
      if (
        categoryParam.length > 0 &&
        (ALL_PARTICIPANT_CATEGORIES as readonly string[]).includes(categoryParam)
      ) {
        if (categoryParam === UNASSIGNED_AWARD_CATEGORY) {
          filter.$and = [
            {
              $or: [
                { awardCategory: UNASSIGNED_AWARD_CATEGORY },
                { awardCategory: null },
                { awardCategory: mongoose.trusted({ $exists: false }) },
              ],
            },
          ];
        } else {
          filter.awardCategory = categoryParam;
        }
      }
      if (searchParam.length > 0) {
        const rx = new RegExp(escapeRegExp(searchParam.slice(0, 80)), 'i');
        const searchCond = {
          $or: [
            { fullName: rx },
            { email: rx },
            { phone: rx },
            { slug: rx },
            { instagramUrl: rx },
          ],
        };
        if (Array.isArray(filter.$and)) {
          (filter.$and as unknown[]).push(searchCond);
        } else {
          Object.assign(filter, searchCond);
        }
      }

      const [items, total] = await Promise.all([
        Influencer.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Influencer.countDocuments(filter),
      ]);

      const codeIds = items
        .map((item) => item.registrationCodeId)
        .filter((id): id is mongoose.Types.ObjectId => Boolean(id));
      const codes =
        codeIds.length > 0
          ? await RegistrationAccessCode.find({
              _id: mongoose.trusted({ $in: codeIds }),
            })
              .select('issuedById issuedByRole label codeLast4')
              .lean()
          : [];

      const codeMap = new Map(codes.map((c) => [c._id.toString(), c]));
      const actorMap = await resolveStaffActorsByIds(
        codes.map((c) => c.issuedById.toString())
      );

      res.json({
        ok: true,
        items: items.map((item) => {
          const code = item.registrationCodeId
            ? codeMap.get(item.registrationCodeId.toString())
            : undefined;
          const mediator = code ? actorMap.get(code.issuedById.toString()) : undefined;
          return {
            id: item._id.toString(),
            fullName: item.fullName,
            slug: item.slug,
            awardCategory: resolveStoredAwardCategory(item.awardCategory),
            profilePhotoUrl: item.profilePhotoUrl,
            instagramUrl: item.instagramUrl,
            email: item.email,
            phone: item.phone,
            bio: item.bio,
            registrationSource:
              item.registrationSource ?? (item.registrationCodeId ? 'code' : 'direct'),
            approvalStatus: item.approvalStatus,
            rejectionReason: item.rejectionReason,
            reviewedAt: item.reviewedAt ? item.reviewedAt.toISOString() : null,
            isActive: item.isActive,
            publicLinkActive: item.publicLinkActive,
            voteCount: item.voteCount,
            assignedMediator: mediator
              ? {
                  id: mediator.id,
                  name: mediator.name,
                  email: mediator.email,
                  role: mediator.role,
                }
              : null,
            codeLast4: code?.codeLast4 ?? null,
            deletedAt: item.deletedAt ? item.deletedAt.toISOString() : null,
            createdAt: item.createdAt.toISOString(),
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

  router.get('/influencers/:id', async (req, res, next) => {
    try {
      const id = String(req.params.id ?? '');
      if (!mongoose.isValidObjectId(id)) {
        throw new AppError('Invalid influencer ID.', 400, 'INVALID_ID');
      }

      const item = await Influencer.findById(id).lean();
      if (!item) {
        throw new AppError('Influencer not found.', 404, 'INFLUENCER_NOT_FOUND');
      }

      const code = item.registrationCodeId
        ? await RegistrationAccessCode.findById(item.registrationCodeId)
            .select('issuedById issuedByRole label codeLast4 redeemedAt')
            .lean()
        : null;

      const actorIds = [
        ...(code ? [code.issuedById.toString()] : []),
        ...(item.reviewedById ? [item.reviewedById.toString()] : []),
      ];
      const actorMap = await resolveStaffActorsByIds(actorIds);
      const assignedMediator = code ? actorMap.get(code.issuedById.toString()) : undefined;
      const reviewer = item.reviewedById
        ? actorMap.get(item.reviewedById.toString())
        : undefined;

      res.json({
        ok: true,
        influencer: {
          id: item._id.toString(),
          fullName: item.fullName,
          slug: item.slug,
          awardCategory: resolveStoredAwardCategory(item.awardCategory),
          profilePhotoUrl: item.profilePhotoUrl,
          instagramUrl: item.instagramUrl,
          email: item.email,
          phone: item.phone,
          bio: item.bio,
          registrationSource:
            item.registrationSource ?? (item.registrationCodeId ? 'code' : 'direct'),
          approvalStatus: item.approvalStatus,
          rejectionReason: item.rejectionReason,
          reviewedAt: item.reviewedAt ? item.reviewedAt.toISOString() : null,
          reviewedByName: reviewer?.name ?? null,
          isActive: item.isActive,
          publicLinkActive: item.publicLinkActive,
          voteCount: item.voteCount,
          assignedMediator: assignedMediator ?? null,
          codeLast4: code?.codeLast4 ?? null,
          codeLabel: code?.label ?? null,
          createdAt: item.createdAt.toISOString(),
          updatedAt: item.updatedAt.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
