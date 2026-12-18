import crypto from 'node:crypto';
import mongoose from 'mongoose';
import type { AppEnv } from '../config/env.js';
import type { AwardCategory } from '../constants/awards.js';
import { isDuplicateKeyError, runInTransaction } from '../config/transaction.js';
import { AppError } from '../middleware/errorHandler.js';
import { Influencer } from '../models/Influencer.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import {
  generateRegistrationAccessCode,
  hmacSha256,
  normalizeAccessCode,
} from '../utils/crypto.js';
import {
  normalizeEmail,
  normalizeInstagramUrl,
  normalizePhone,
  slugifyName,
} from '../utils/sanitize.js';
import { recordAuditLog } from './audit.service.js';
import { assertValidProfilePhotoUrl } from './cloudinary.service.js';
import type { TurnstileVerifier } from './turnstile.service.js';

export async function createAccessCode(params: {
  env: AppEnv;
  label: string;
  expiresAt: Date;
  notes?: string | undefined;
  issuedById: string;
  issuedByRole: 'admin' | 'mediator';
  ipHash: string | null;
}) {
  if (params.expiresAt.getTime() <= Date.now()) {
    throw new AppError(
      'Code expiry time must be in the future.',
      400,
      'INVALID_EXPIRY'
    );
  }

  const { plainCode, normalizedCode, last4 } = generateRegistrationAccessCode();
  const codeHash = hmacSha256(params.env.accessCodeHmacSecret, normalizedCode);

  const created = await RegistrationAccessCode.create({
    label: params.label.trim(),
    codeHash,
    codeLast4: last4,
    status: 'active',
    issuedById: new mongoose.Types.ObjectId(params.issuedById),
    issuedByRole: params.issuedByRole,
    expiresAt: params.expiresAt,
    notes: params.notes?.trim() ?? null,
  });

  await recordAuditLog({
    actorId: params.issuedById,
    actorRole: params.issuedByRole,
    action: 'ACCESS_CODE_GENERATED',
    targetType: 'RegistrationAccessCode',
    targetId: created._id.toString(),
    outcome: 'success',
    metadata: {
      label: created.label,
      codeLast4: created.codeLast4,
      expiresAt: created.expiresAt.toISOString(),
    },
    ipHash: params.ipHash,
  });

  return {
    plainCode,
    code: {
      id: created._id.toString(),
      label: created.label,
      codeLast4: created.codeLast4,
      status: created.status,
      expiresAt: created.expiresAt.toISOString(),
      issuedById: created.issuedById.toString(),
      issuedByRole: created.issuedByRole,
      createdAt: created.createdAt.toISOString(),
    },
  };
}

export async function revokeAccessCode(params: {
  codeId: string;
  actorId: string;
  actorRole: 'admin' | 'mediator';
  ipHash: string | null;
}) {
  if (!mongoose.isValidObjectId(params.codeId)) {
    throw new AppError('Invalid access code ID.', 400, 'INVALID_ID');
  }

  const existing = await RegistrationAccessCode.findOne({
    _id: params.codeId,
    deletedAt: null,
  });
  if (!existing) {
    throw new AppError('Access code not found.', 404, 'ACCESS_CODE_NOT_FOUND');
  }

  if (existing.status !== 'active') {
    throw new AppError(
      `Only active access codes can be revoked (current status: ${existing.status}).`,
      409,
      'ACCESS_CODE_NOT_ACTIVE'
    );
  }

  const updated = await RegistrationAccessCode.findOneAndUpdate(
    { _id: existing._id, status: 'active' },
    {
      $set: {
        status: 'revoked',
        revokedAt: new Date(),
        revokedById: new mongoose.Types.ObjectId(params.actorId),
        revokedByRole: params.actorRole,
      },
    },
    { returnDocument: 'after' }
  );

  if (!updated) {
    throw new AppError('Access code state changed concurrently.', 409, 'ACCESS_CODE_CONFLICT');
  }

  await recordAuditLog({
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: 'ACCESS_CODE_REVOKED',
    targetType: 'RegistrationAccessCode',
    targetId: updated._id.toString(),
    outcome: 'success',
    metadata: { codeLast4: updated.codeLast4 },
    ipHash: params.ipHash,
  });

  return updated;
}

export async function verifyCodeAvailability(env: AppEnv, plainCode: string) {
  const normalized = normalizeAccessCode(plainCode);
  if (normalized.length < 8) {
    throw new AppError('Invalid registration access code.', 400, 'INVALID_ACCESS_CODE');
  }

  const codeHash = hmacSha256(env.accessCodeHmacSecret, normalized);
  const record = await RegistrationAccessCode.findOne({
    codeHash,
    deletedAt: null,
  })
    .select('+codeHash')
    .lean();

  if (!record) {
    throw new AppError('Invalid registration access code.', 404, 'INVALID_ACCESS_CODE');
  }
  if (record.status === 'revoked') {
    throw new AppError('This registration access code has been revoked.', 403, 'ACCESS_CODE_REVOKED');
  }
  if (record.status === 'redeemed') {
    throw new AppError('This registration access code has already been used.', 409, 'ACCESS_CODE_REDEEMED');
  }
  if (record.expiresAt.getTime() <= Date.now()) {
    throw new AppError('This registration access code has expired.', 410, 'ACCESS_CODE_EXPIRED');
  }

  return {
    valid: true,
    codeId: record._id.toString(),
    codeHash: record.codeHash,
    codeLast4: record.codeLast4,
    label: record.label,
    expiresAt: record.expiresAt.toISOString(),
  };
}

export interface CreatorRegistrationInput {
  fullName: string;
  awardCategory: AwardCategory;
  profilePhotoUrl: string;
  profilePhotoPublicId?: string | undefined;
  instagramUrl: string;
  email: string;
  phone: string;
  bio?: string | undefined;
  accessCode?: string | undefined;
  turnstileToken?: string | undefined;
}

export interface CreatorRegistrationSessionBinding {
  codeId: string;
  codeHash: string;
  googleSub: string;
  googleEmail: string;
}

export async function redeemCodeAndRegisterInfluencer(params: {
  env: AppEnv;
  input: CreatorRegistrationInput;
  session: CreatorRegistrationSessionBinding;
  remoteIp: string;
  ipHash: string | null;
  turnstileVerifier: TurnstileVerifier;
}) {
  const {
    env,
    input,
    session: boundSession,
    remoteIp,
    ipHash,
    turnstileVerifier,
  } = params;

  if (!mongoose.isValidObjectId(boundSession.codeId)) {
    throw new AppError(
      'Please verify a valid registration access code first.',
      403,
      'REGISTRATION_CODE_REQUIRED'
    );
  }

  if (input.accessCode !== undefined && input.accessCode.trim().length > 0) {
    const normalizedCode = normalizeAccessCode(input.accessCode);
    const providedHash = hmacSha256(env.accessCodeHmacSecret, normalizedCode);
    if (providedHash !== boundSession.codeHash) {
      await recordAuditLog({
        actorRole: 'creator',
        action: 'ACCESS_CODE_REASSIGNMENT_BLOCKED',
        targetType: 'RegistrationAccessCode',
        targetId: boundSession.codeId,
        outcome: 'blocked',
        ipHash,
      });
      throw new AppError(
        'Submitted access code does not match your verified session.',
        403,
        'ACCESS_CODE_REASSIGNMENT_BLOCKED'
      );
    }
  }

  if (env.turnstileConfigured) {
    const token = input.turnstileToken?.trim() ?? '';
    const turnstileOk =
      token.length >= 5 && (await turnstileVerifier.verify(token, remoteIp));
    if (!turnstileOk) {
      await recordAuditLog({
        actorRole: 'creator',
        action: 'REGISTER_TURNSTILE_FAILED',
        outcome: 'blocked',
        metadata: { codeId: boundSession.codeId },
        ipHash,
      });
      throw new AppError(
        'Human verification failed. Please complete the security check and retry.',
        403,
        'TURNSTILE_VERIFICATION_FAILED'
      );
    }
  }

  assertValidProfilePhotoUrl(input.profilePhotoUrl, env);

  const normalizedEmail = normalizeEmail(input.email);
  const normalizedPhone = normalizePhone(input.phone);

  let normalizedInstagram: string;
  try {
    normalizedInstagram = normalizeInstagramUrl(input.instagramUrl);
  } catch (err) {
    throw new AppError(
      err instanceof Error ? err.message : 'Invalid Instagram URL.',
      400,
      'INVALID_INSTAGRAM_URL'
    );
  }

  const now = new Date();
  const influencerId = new mongoose.Types.ObjectId();

  let createdInfluencer;
  try {
    createdInfluencer = await runInTransaction(async (mongoSession) => {
      const duplicateRegistration = await Influencer.findOne({
        email: normalizedEmail,
        approvalStatus: mongoose.trusted({ $in: ['pending', 'approved'] }),
        deletedAt: null,
      })
        .session(mongoSession)
        .select('_id')
        .lean();

      if (duplicateRegistration) {
        throw new AppError(
          'A participant registration with this email address already exists.',
          409,
          'DUPLICATE_REGISTRATION'
        );
      }

      const redeemedCode = await RegistrationAccessCode.findOneAndUpdate(
        {
          _id: new mongoose.Types.ObjectId(boundSession.codeId),
          codeHash: boundSession.codeHash,
          status: 'active',
          deletedAt: null,
          expiresAt: mongoose.trusted({ $gt: now }),
        },
        {
          $set: {
            status: 'redeemed',
            redeemedAt: now,
            redeemedByInfluencerId: influencerId,
          },
        },
        { returnDocument: 'after', session: mongoSession }
      );

      if (!redeemedCode) {
        const existing = await RegistrationAccessCode.findOne({
          _id: new mongoose.Types.ObjectId(boundSession.codeId),
          deletedAt: null,
        })
          .session(mongoSession)
          .lean();

        if (!existing) {
          throw new AppError('Invalid registration access code.', 404, 'INVALID_ACCESS_CODE');
        }
        if (existing.status === 'revoked') {
          throw new AppError(
            'This registration access code has been revoked.',
            403,
            'ACCESS_CODE_REVOKED'
          );
        }
        if (existing.status === 'redeemed') {
          throw new AppError(
            'This registration access code has already been used.',
            409,
            'ACCESS_CODE_REDEEMED'
          );
        }
        throw new AppError(
          'This registration access code has expired.',
          410,
          'ACCESS_CODE_EXPIRED'
        );
      }

      const uniqueSuffix = crypto.randomBytes(3).toString('hex');
      const slug = `${slugifyName(input.fullName)}-${uniqueSuffix}`;

      const [influencer] = await Influencer.create(
        [
          {
            _id: influencerId,
            fullName: input.fullName.trim(),
            slug,
            awardCategory: input.awardCategory,
            profilePhotoUrl: input.profilePhotoUrl.trim(),
            profilePhotoPublicId: input.profilePhotoPublicId?.trim() ?? null,
            instagramUrl: normalizedInstagram,
            email: normalizedEmail,
            phone: normalizedPhone,
            bio: input.bio?.trim() ?? null,
            registrationCodeId: redeemedCode._id,
            registrationSource: 'code',
            approvalStatus: 'pending',
            isActive: true,
            publicLinkActive: false,
            voteCount: 0,
          },
        ],
        { session: mongoSession }
      );

      return { influencer: influencer!, codeLast4: redeemedCode.codeLast4 };
    });
  } catch (err) {
    if (err instanceof AppError) {
      await recordAuditLog({
        actorRole: 'creator',
        action: 'ACCESS_CODE_REDEMPTION_FAILED',
        targetType: 'RegistrationAccessCode',
        targetId: boundSession.codeId,
        outcome: 'blocked',
        metadata: { errorCode: err.code },
        ipHash,
      });
      throw err;
    }

    if (isDuplicateKeyError(err)) {
      await recordAuditLog({
        actorRole: 'creator',
        action: 'ACCESS_CODE_REDEMPTION_CONFLICT',
        targetType: 'RegistrationAccessCode',
        targetId: boundSession.codeId,
        outcome: 'blocked',
        ipHash,
      });
      throw new AppError(
        'This registration access code has already been used.',
        409,
        'ACCESS_CODE_REDEEMED'
      );
    }

    throw err;
  }

  await recordAuditLog({
    actorId: createdInfluencer.influencer._id.toString(),
    actorRole: 'creator',
    action: 'ACCESS_CODE_REDEEMED',
    targetType: 'Influencer',
    targetId: createdInfluencer.influencer._id.toString(),
    outcome: 'success',
    metadata: {
      codeLast4: createdInfluencer.codeLast4,
      awardCategory: createdInfluencer.influencer.awardCategory,
      approvalStatus: 'pending',
    },
    ipHash,
  });

  return createdInfluencer.influencer;
}
