import mongoose from 'mongoose';
import { AppError } from '../middleware/errorHandler.js';
import { DeviceRiskRecord } from '../models/DeviceRiskRecord.js';
import { ExportBatch } from '../models/ExportBatch.js';
import { Influencer } from '../models/Influencer.js';
import { Mediator } from '../models/Mediator.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import { Vote } from '../models/Vote.js';
import { recordAuditLog } from './audit.service.js';
import { invalidatePublicInfluencerCache } from '../routes/public.routes.js';

export type DeletableResource =
  | 'influencers'
  | 'mediators'
  | 'codes'
  | 'votes'
  | 'device_risks';

export type DeletionMode = 'soft' | 'permanent';

export interface DeletionFilterInput {
  ids?: string[];
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  status?: 'active' | 'redeemed' | 'revoked';
  beforeDate?: string;
}

function buildTargetFilter(
  resource: string,
  filterInput: DeletionFilterInput | undefined,
  mode: DeletionMode
): Record<string, unknown> {
  if (resource === 'voter_identities') {
    throw new AppError(
      'VoterIdentity records enforce global one-vote integrity and cannot be deleted through operational delete controls.',
      403,
      'LEDGER_PROTECTED'
    );
  }

  const filter: Record<string, unknown> = {};

  if (resource !== 'device_risks') {
    filter.deletedAt = mode === 'soft' ? null : mongoose.trusted({ $ne: null });
  }

  if (filterInput?.ids && filterInput.ids.length > 0) {
    const validIds = filterInput.ids
      .filter((id) => mongoose.isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    if (validIds.length === 0) {
      throw new AppError('No valid record IDs provided.', 400, 'INVALID_IDS');
    }
    filter._id = mongoose.trusted({ $in: validIds });
  }

  if (resource === 'influencers' && filterInput?.approvalStatus) {
    filter.approvalStatus = filterInput.approvalStatus;
  }

  if (resource === 'codes' && filterInput?.status) {
    filter.status = filterInput.status;
  }

  if (filterInput?.beforeDate) {
    const before = new Date(filterInput.beforeDate);
    if (Number.isNaN(before.getTime())) {
      throw new AppError('Invalid beforeDate filter.', 400, 'INVALID_DATE');
    }
    filter.createdAt = mongoose.trusted({ $lte: before });
  }

  return filter;
}

async function countForResource(
  resource: DeletableResource,
  filter: Record<string, unknown>
): Promise<number> {
  switch (resource) {
    case 'influencers':
      return Influencer.countDocuments(filter);
    case 'mediators':
      return Mediator.countDocuments(filter);
    case 'codes':
      return RegistrationAccessCode.countDocuments(filter);
    case 'votes':
      return Vote.countDocuments(filter);
    case 'device_risks':
      return DeviceRiskRecord.countDocuments(filter);
  }
}

export async function previewDeletion(params: {
  resource: string;
  filter?: DeletionFilterInput;
  mode: DeletionMode;
}) {
  const { resource, filter, mode } = params;
  if (resource === 'voter_identities') {
    throw new AppError(
      'Permanent VoterIdentity ledger cannot be deleted. One-vote enforcement remains protected.',
      403,
      'LEDGER_PROTECTED'
    );
  }

  if (
    resource !== 'influencers' &&
    resource !== 'mediators' &&
    resource !== 'codes' &&
    resource !== 'votes' &&
    resource !== 'device_risks'
  ) {
    throw new AppError('Unsupported deletion resource.', 400, 'INVALID_RESOURCE');
  }

  const mongoFilter = buildTargetFilter(resource, filter, mode);
  const affectedCount = await countForResource(resource, mongoFilter);

  let unverifiedBackupCount = 0;
  if (resource === 'votes' && mode === 'permanent' && affectedCount > 0) {
    const verifiedBatchIds = await ExportBatch.find({
      verificationStatus: 'verified',
    })
      .select('_id')
      .lean();
    const verifiedIds = verifiedBatchIds.map((b) => b._id);
    unverifiedBackupCount = await Vote.countDocuments({
      ...mongoFilter,
      ...(verifiedIds.length > 0
        ? { exportBatchId: mongoose.trusted({ $nin: verifiedIds }) }
        : {}),
    });
  }

  const requiresVerifiedBackup =
    resource === 'votes' && mode === 'permanent' && unverifiedBackupCount > 0;

  return {
    resource,
    mode,
    affectedCount,
    requiresVerifiedBackup,
    unverifiedBackupCount,
    canProceed: affectedCount > 0 && !requiresVerifiedBackup,
    warning:
      resource === 'votes'
        ? 'Permanent VoterIdentity records are NEVER deleted; affected voters still cannot vote again.'
        : mode === 'soft'
          ? 'Records will be soft-deleted/archived and excluded from active views.'
          : 'Permanent deletion cannot be undone.',
  };
}

export async function executeDeletion(params: {
  resource: string;
  filter?: DeletionFilterInput;
  mode: DeletionMode;
  confirmCount: number;
  permanentConfirm?: string | undefined;
  reason: string;
  adminId: string;
  ipHash: string | null;
}) {
  const {
    resource,
    filter,
    mode,
    confirmCount,
    permanentConfirm,
    reason,
    adminId,
    ipHash,
  } = params;

  const preview = await previewDeletion({
    resource,
    ...(filter ? { filter } : {}),
    mode,
  });

  if (preview.affectedCount === 0) {
    throw new AppError(
      'No matching records found for deletion.',
      404,
      'NO_MATCHING_RECORDS'
    );
  }

  if (preview.affectedCount !== confirmCount) {
    throw new AppError(
      `Affected record count changed (expected ${confirmCount}, actual ${preview.affectedCount}). Please preview again before confirming.`,
      409,
      'COUNT_MISMATCH'
    );
  }

  if (mode === 'permanent') {
    if (permanentConfirm !== 'PERMANENTLY_DELETE') {
      throw new AppError(
        'Permanent deletion requires explicit confirmation text: PERMANENTLY_DELETE.',
        400,
        'PERMANENT_CONFIRM_REQUIRED'
      );
    }
    if (preview.requiresVerifiedBackup) {
      throw new AppError(
        `Cannot permanently delete ${preview.unverifiedBackupCount} vote(s) without a verified archive batch backup first.`,
        409,
        'BACKUP_VERIFICATION_REQUIRED'
      );
    }
  }

  const typedResource = resource as DeletableResource;
  const mongoFilter = buildTargetFilter(typedResource, filter, mode);
  const now = new Date();
  const adminObjId = new mongoose.Types.ObjectId(adminId);
  let executedCount = 0;

  if (mode === 'soft') {
    const softPatch = {
      deletedAt: now,
      deletedByAdminId: adminObjId,
      deleteReason: reason.trim(),
    };

    switch (typedResource) {
      case 'influencers': {
        const res = await Influencer.updateMany(mongoFilter, {
          $set: { ...softPatch, isActive: false, publicLinkActive: false },
        });
        executedCount = res.modifiedCount;
        invalidatePublicInfluencerCache();
        break;
      }
      case 'mediators': {
        const res = await Mediator.updateMany(mongoFilter, {
          $set: { ...softPatch, isActive: false },
          $inc: { tokenVersion: 1 },
        });
        executedCount = res.modifiedCount;
        break;
      }
      case 'codes': {
        const res = await RegistrationAccessCode.updateMany(mongoFilter, {
          $set: softPatch,
        });
        executedCount = res.modifiedCount;
        break;
      }
      case 'votes': {
        const votesToSoftDelete = await Vote.find(mongoFilter)
          .select('_id influencerId reviewStatus')
          .lean();
        const res = await Vote.updateMany(mongoFilter, {
          $set: softPatch,
        });
        executedCount = res.modifiedCount;

        // Keep operational Influencer.voteCount aligned strictly with counted (approved) non-deleted votes.
        const decrementByInfluencer = new Map<string, number>();
        for (const v of votesToSoftDelete) {
          if (v.reviewStatus === 'pending_review' || v.reviewStatus === 'rejected') {
            continue;
          }
          const key = v.influencerId.toString();
          decrementByInfluencer.set(key, (decrementByInfluencer.get(key) ?? 0) + 1);
        }
        await Promise.all(
          Array.from(decrementByInfluencer.entries()).map(([infId, dec]) =>
            Influencer.updateOne(
              { _id: infId, voteCount: mongoose.trusted({ $gte: dec }) },
              { $inc: { voteCount: -dec } }
            )
          )
        );
        break;
      }
      case 'device_risks': {
        const res = await DeviceRiskRecord.deleteMany(mongoFilter);
        executedCount = res.deletedCount;
        break;
      }
    }
  } else {
    switch (typedResource) {
      case 'influencers': {
        const res = await Influencer.deleteMany(mongoFilter);
        executedCount = res.deletedCount;
        break;
      }
      case 'mediators': {
        const res = await Mediator.deleteMany(mongoFilter);
        executedCount = res.deletedCount;
        break;
      }
      case 'codes': {
        const res = await RegistrationAccessCode.deleteMany(mongoFilter);
        executedCount = res.deletedCount;
        break;
      }
      case 'votes': {
        const res = await Vote.deleteMany(mongoFilter);
        executedCount = res.deletedCount;
        break;
      }
      case 'device_risks': {
        const res = await DeviceRiskRecord.deleteMany(mongoFilter);
        executedCount = res.deletedCount;
        break;
      }
    }
  }

  await recordAuditLog({
    actorId: adminId,
    actorRole: 'admin',
    action:
      mode === 'soft' ? 'RECORDS_SOFT_DELETED' : 'RECORDS_PERMANENTLY_DELETED',
    targetType: typedResource,
    targetId: filter?.ids?.join(',').slice(0, 110) ?? 'bulk-filter',
    outcome: 'success',
    metadata: {
      resource: typedResource,
      mode,
      affectedCount: executedCount,
      reason: reason.trim(),
    },
    ipHash,
  });

  return {
    resource: typedResource,
    mode,
    affectedCount: executedCount,
  };
}
