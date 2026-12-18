import mongoose from 'mongoose';
import type { AppEnv } from '../config/env.js';
import {
  isDuplicateKeyError,
  isWriteConflictError,
  runInTransaction,
} from '../config/transaction.js';
import { AppError } from '../middleware/errorHandler.js';
import { DeviceRiskRecord } from '../models/DeviceRiskRecord.js';
import { Influencer } from '../models/Influencer.js';
import { Vote, type VoteReviewStatus, type VoteRiskLevel } from '../models/Vote.js';
import { VoterIdentity } from '../models/VoterIdentity.js';
import { VoterProfile } from '../models/VoterProfile.js';
import { hmacSha256, normalizeIpAddress } from '../utils/crypto.js';
import { normalizeEmail } from '../utils/sanitize.js';
import { recordAuditLog } from './audit.service.js';
import type { VoterTokenPayload } from './auth.service.js';
import {
  classifyVoteFraudRisk,
  computeDeviceRisk,
  measureDistinctAccountCounts,
  recordDeviceRiskFlagAudit,
  type ClientRiskSignals,
  type InstallCookieContext,
} from './deviceRisk.service.js';
import { assertVotingOpen } from './event.service.js';
import {
  createAnonymizerDetector,
  createGeoCountryVerifier,
  evaluateVoterLocationAndPrivacy,
  type AnonymizerDetector,
  type GeoCountryVerifier,
} from './geoLocation.service.js';
import type { TurnstileVerifier } from './turnstile.service.js';
import {
  decryptVoterProfileDoc,
  getDecryptedVoterProfileBySub,
} from './voterProfile.service.js';

export interface SubmitVoteParams {
  env: AppEnv;
  voter: VoterTokenPayload;
  influencerSlug: string;
  turnstileToken: string;
  remoteIp: string;
  installContext: InstallCookieContext;
  clientSignals?: ClientRiskSignals;
  turnstileVerifier: TurnstileVerifier;
  geoCountryVerifier?: GeoCountryVerifier | undefined;
  anonymizerDetector?: AnonymizerDetector | undefined;
  now?: Date;
}

export interface VoterEligibilityProfileDto {
  fullName: string;
  verifiedEmail: string;
  age: number;
  residentialAddress: string;
  phone: string;
  submittedAt: string;
}

export async function getVoterEligibilityStatus(
  env: AppEnv,
  googleSub: string
): Promise<{
  hasVoted: boolean;
  votedAt: string | null;
  voteReviewStatus: VoteReviewStatus | null;
  hasProfile: boolean;
  profile: VoterEligibilityProfileDto | null;
}> {
  const googleSubHash = hmacSha256(env.voterIdentityHmacSecret, googleSub);
  const [existing, decryptedProfile] = await Promise.all([
    VoterIdentity.findOne({ googleSubHash })
      .select('hasVoted votedAt voteId')
      .lean(),
    getDecryptedVoterProfileBySub(env, googleSub),
  ]);

  const profileDto: VoterEligibilityProfileDto | null = decryptedProfile
    ? {
        fullName: decryptedProfile.fullName,
        verifiedEmail: decryptedProfile.verifiedEmail,
        age: decryptedProfile.age,
        residentialAddress: decryptedProfile.residentialAddress,
        phone: decryptedProfile.phone,
        submittedAt: decryptedProfile.submittedAt.toISOString(),
      }
    : null;

  if (!existing) {
    return {
      hasVoted: false,
      votedAt: null,
      voteReviewStatus: null,
      hasProfile: Boolean(profileDto),
      profile: profileDto,
    };
  }

  let voteReviewStatus: VoteReviewStatus | null = 'approved';
  if (existing.voteId) {
    const voteDoc = await Vote.findById(existing.voteId)
      .select('reviewStatus deletedAt')
      .lean();
    if (voteDoc && !voteDoc.deletedAt) {
      voteReviewStatus = voteDoc.reviewStatus ?? 'approved';
    }
  }

  return {
    hasVoted: existing.hasVoted,
    votedAt: existing.votedAt.toISOString(),
    voteReviewStatus,
    hasProfile: Boolean(profileDto),
    profile: profileDto,
  };
}

export async function submitVote(params: SubmitVoteParams) {
  const {
    env,
    voter,
    influencerSlug,
    turnstileToken,
    remoteIp,
    installContext,
    clientSignals,
    turnstileVerifier,
    geoCountryVerifier = createGeoCountryVerifier(env),
    anonymizerDetector = createAnonymizerDetector(env),
    now = new Date(),
  } = params;

  const normalizedIp = normalizeIpAddress(remoteIp);
  const ipHash = hmacSha256(env.ipHashSalt, normalizedIp);

  // 1. Validate server-side event schedule and pause status.
  await assertVotingOpen(env, now);

  // 2. Verify target influencer is approved, active, and publicly voteable.
  const normalizedSlug = influencerSlug.trim().toLowerCase();
  const influencer = await Influencer.findOne({
    slug: normalizedSlug,
    deletedAt: null,
  }).lean();

  if (!influencer) {
    throw new AppError('Influencer profile not found.', 404, 'INFLUENCER_NOT_FOUND');
  }

  if (
    influencer.approvalStatus !== 'approved' ||
    !influencer.isActive ||
    !influencer.publicLinkActive
  ) {
    throw new AppError(
      'This creator profile is not approved for public voting.',
      403,
      'INFLUENCER_NOT_APPROVED'
    );
  }

  // 3. Verify Cloudflare Turnstile bot protection on backend.
  const turnstileOk = await turnstileVerifier.verify(turnstileToken, remoteIp);
  if (!turnstileOk) {
    await recordAuditLog({
      actorRole: 'voter',
      action: 'VOTE_TURNSTILE_FAILED',
      targetType: 'Influencer',
      targetId: influencer._id.toString(),
      outcome: 'blocked',
      ipHash,
    });
    throw new AppError(
      'Human verification failed. Please retry the security check.',
      403,
      'TURNSTILE_VERIFICATION_FAILED'
    );
  }

  // 4. Fail-closed India-only geo-restriction + server-side anonymizer check before any voter lookup/mutation.
  const geoEvaluation = await evaluateVoterLocationAndPrivacy({
    rawIp: normalizedIp,
    geoVerifier: geoCountryVerifier,
    anonymizerDetector,
    now,
  });

  if (!geoEvaluation.allowed) {
    const auditAction =
      geoEvaluation.errorCode === 'VOTING_LOCATION_UNVERIFIED'
        ? 'VOTE_GEO_UNVERIFIED_BLOCKED'
        : geoEvaluation.errorCode === 'VOTING_ANONYMIZER_NOT_ALLOWED'
          ? 'VOTE_ANONYMIZER_BLOCKED'
          : 'VOTE_GEO_BLOCKED';

    await recordAuditLog({
      actorRole: 'voter',
      action: auditAction,
      targetType: 'Influencer',
      targetId: influencer._id.toString(),
      outcome: 'blocked',
      metadata: {
        geoCountryCode: geoEvaluation.geo.countryCode,
        geoStatus: geoEvaluation.geo.status,
        geoDecision: geoEvaluation.geo.decision,
        geoReason: geoEvaluation.geo.reason,
        anonymizerDecision: geoEvaluation.anonymizer.status,
        anonymizerCategories: geoEvaluation.anonymizer.categories,
        anonymizerProvider: geoEvaluation.anonymizer.provider,
        geoCheckedAt: geoEvaluation.geo.checkedAt.toISOString(),
      },
      ipHash,
    });

    throw new AppError(
      geoEvaluation.voterMessage,
      geoEvaluation.httpStatus,
      geoEvaluation.errorCode
    );
  }

  // 5. Derive HMAC-protected global Google sub identifier.
  const googleSubHash = hmacSha256(env.voterIdentityHmacSecret, voter.sub);
  const emailHash = hmacSha256(
    env.voterIdentityHmacSecret,
    normalizeEmail(voter.email)
  );

  // 6. Fast pre-check (database unique constraints remain authoritative for concurrency).
  const alreadyVoted = await VoterIdentity.exists({ googleSubHash });
  if (alreadyVoted) {
    await recordAuditLog({
      actorRole: 'voter',
      action: 'VOTE_REJECTED_DUPLICATE',
      targetType: 'Influencer',
      targetId: influencer._id.toString(),
      outcome: 'blocked',
      metadata: { reason: 'ALREADY_VOTED' },
      ipHash,
    });
    throw new AppError(
      'One vote per voter is allowed across the entire event.',
      409,
      'ALREADY_VOTED'
    );
  }

  // 7. Enforce mandatory verified VoterProfile before accepting or recording any vote.
  const rawVoterProfile = await VoterProfile.findOne({ googleSubHash }).lean();
  if (!rawVoterProfile) {
    await recordAuditLog({
      actorRole: 'voter',
      action: 'VOTE_REJECTED_MISSING_PROFILE',
      targetType: 'Influencer',
      targetId: influencer._id.toString(),
      outcome: 'blocked',
      metadata: { reason: 'VOTER_PROFILE_REQUIRED' },
      ipHash,
    });
    throw new AppError(
      'Mandatory voter information must be completed before casting a vote.',
      403,
      'VOTER_PROFILE_REQUIRED'
    );
  }
  const verifiedProfile = decryptVoterProfileDoc(env, rawVoterProfile);

  // 8. Compute IP + device risk signals (persisted inside transaction so failed/duplicate votes leave no orphans).
  const geoMetadata = {
    geoCountryCode: geoEvaluation.geo.countryCode,
    geoDecision: geoEvaluation.geo.decision,
    anonymizerDecision: geoEvaluation.anonymizer.status,
    geoCheckedAt: geoEvaluation.geo.checkedAt,
  };

  const deviceRisk = await computeDeviceRisk({
    env,
    installContext,
    ...(clientSignals ? { clientSignals } : {}),
    remoteIp: normalizedIp,
    googleSubHash,
    influencerId: influencer._id,
    geoMetadata,
    now,
  });

  // 7. Persist permanent voter identity ledger + vote + device risk atomically inside transaction.
  // Keeping Influencer.voteCount update immediately post-commit avoids single-doc WriteConflict
  // lock contention when thousands of distinct voters vote for the same participant simultaneously.
  const voterIdentityId = new mongoose.Types.ObjectId();
  const voteId = new mongoose.Types.ObjectId();
  const votedAt = new Date(now);

  try {
    const persistedVote = await runInTransaction(async (session) => {
      const stillOpen = await Influencer.exists({
        _id: influencer._id,
        approvalStatus: 'approved',
        isActive: true,
        publicLinkActive: true,
        deletedAt: null,
      }).session(session);

      if (!stillOpen) {
        throw new AppError(
          'This creator profile is no longer open for voting.',
          403,
          'INFLUENCER_NOT_APPROVED'
        );
      }

      await VoterIdentity.create(
        [
          {
            _id: voterIdentityId,
            googleSubHash,
            emailHash,
            hasVoted: true,
            votedAt,
            voteId,
            deviceRiskScore: deviceRisk.riskScore,
          },
        ],
        { session }
      );

      const [voteDoc] = await Vote.create(
        [
          {
            _id: voteId,
            voterIdentityId,
            voterProfileId: rawVoterProfile._id,
            googleSubHash,
            voterName: verifiedProfile.fullName,
            voterEmail: verifiedProfile.verifiedEmail,
            influencerId: influencer._id,
            influencerNameSnapshot: influencer.fullName,
            deviceRecordId: deviceRisk.recordId,
            ipHash: deviceRisk.ipHash,
            installIdHash: deviceRisk.installIdHash,
            riskLevel: deviceRisk.riskLevel,
            riskScore: deviceRisk.riskScore,
            riskSignals: deviceRisk.riskSignals,
            ipDistinctAccounts24h: deviceRisk.ipDistinctAccounts24h,
            ipDistinctAccountsLifetime: deviceRisk.ipDistinctAccountsLifetime,
            installDistinctAccounts24h: deviceRisk.installDistinctAccounts24h,
            geoCountryCode: deviceRisk.geoCountryCode,
            geoDecision: deviceRisk.geoDecision,
            anonymizerDecision: deviceRisk.anonymizerDecision,
            geoCheckedAt: deviceRisk.geoCheckedAt,
            reviewStatus: deviceRisk.voteReviewStatus,
            turnstileVerifiedAt: votedAt,
            votedAt,
          },
        ],
        { session }
      );

      await DeviceRiskRecord.create(
        [
          {
            ...deviceRisk.documentPayload,
            voterIdentityId,
          },
        ],
        { session }
      );

      return voteDoc!;
    });

    // Post-commit concurrency check: if simultaneous unique-account votes from the same IP or install
    // committed at the same instant, escalate risk/review status BEFORE counting in Influencer.voteCount.
    const postWindow24h = new Date(votedAt.getTime() - 24 * 60 * 60 * 1000);
    const postCounts = await measureDistinctAccountCounts({
      ipHash: deviceRisk.ipHash,
      installIdHash: deviceRisk.installIdHash,
      googleSubHash,
      window24h: postWindow24h,
    });

    const finalIpDistinct24h = Math.max(
      deviceRisk.ipDistinctAccounts24h,
      postCounts.totalCommittedIpDistinct24h
    );
    const finalIpDistinctLifetime = Math.max(
      deviceRisk.ipDistinctAccountsLifetime,
      postCounts.totalCommittedIpDistinctLifetime
    );
    const finalInstallDistinct24h = Math.max(
      deviceRisk.installDistinctAccounts24h,
      postCounts.totalCommittedInstallDistinct24h
    );

    let finalRiskLevel: VoteRiskLevel = deviceRisk.riskLevel;
    let finalRiskScore = deviceRisk.riskScore;
    let finalRiskSignals = deviceRisk.riskSignals;
    let finalAction = deviceRisk.action;
    let finalReviewStatus: VoteReviewStatus = deviceRisk.voteReviewStatus;

    if (
      finalIpDistinct24h > deviceRisk.ipDistinctAccounts24h ||
      finalIpDistinctLifetime > deviceRisk.ipDistinctAccountsLifetime ||
      finalInstallDistinct24h > deviceRisk.installDistinctAccounts24h
    ) {
      const reconciled = classifyVoteFraudRisk({
        env,
        installContext,
        ipDistinctAccounts24h: finalIpDistinct24h,
        ipDistinctAccountsLifetime: finalIpDistinctLifetime,
        installDistinctAccounts24h: finalInstallDistinct24h,
        recentSignalCount: deviceRisk.riskSignals.includes(
          'REPEATED_BROWSER_SIGNAL_CLUSTER'
        )
          ? 3
          : 0,
      });

      finalRiskLevel = reconciled.riskLevel;
      finalRiskScore = reconciled.riskScore;
      finalRiskSignals = reconciled.riskSignals;
      finalAction = reconciled.action;
      finalReviewStatus = reconciled.voteReviewStatus;

      await Promise.all([
        Vote.updateOne(
          { _id: voteId },
          {
            $set: {
              riskLevel: finalRiskLevel,
              riskScore: finalRiskScore,
              riskSignals: finalRiskSignals,
              ipDistinctAccounts24h: finalIpDistinct24h,
              ipDistinctAccountsLifetime: finalIpDistinctLifetime,
              installDistinctAccounts24h: finalInstallDistinct24h,
              reviewStatus: finalReviewStatus,
            },
          }
        ),
        DeviceRiskRecord.updateOne(
          { _id: deviceRisk.recordId },
          {
            $set: {
              riskLevel: finalRiskLevel,
              riskScore: finalRiskScore,
              riskSignals: finalRiskSignals,
              action: finalAction,
              reviewStatus: reconciled.reviewStatus,
              ipDistinctAccounts24h: finalIpDistinct24h,
              ipDistinctAccountsLifetime: finalIpDistinctLifetime,
              installDistinctAccounts24h: finalInstallDistinct24h,
            },
          }
        ),
        VoterIdentity.updateOne(
          { _id: voterIdentityId },
          { $set: { deviceRiskScore: finalRiskScore } }
        ),
      ]);
    }

    await Promise.all([
      finalReviewStatus === 'approved'
        ? Influencer.updateOne(
            { _id: influencer._id },
            { $inc: { voteCount: 1 } }
          )
        : Promise.resolve(),
      recordDeviceRiskFlagAudit({
        recordId: deviceRisk.recordId,
        action: finalAction,
        riskScore: finalRiskScore,
        riskLevel: finalRiskLevel,
        riskSignals: finalRiskSignals,
        voteReviewStatus: finalReviewStatus,
        ipDistinctAccounts24h: finalIpDistinct24h,
        ipDistinctAccountsLifetime: finalIpDistinctLifetime,
        installDistinctAccounts24h: finalInstallDistinct24h,
        ipHash: deviceRisk.ipHash,
        influencerId: influencer._id,
      }),
    ]);

    return {
      voteId: persistedVote._id.toString(),
      influencerSlug: influencer.slug,
      influencerName: influencer.fullName,
      votedAt: persistedVote.votedAt.toISOString(),
      reviewStatus: finalReviewStatus,
      riskLevel: finalRiskLevel,
      message:
        finalReviewStatus === 'pending_review'
          ? 'Your vote has been recorded and placed under verification review due to elevated shared-network or device activity. It will count once verified by an administrator.'
          : 'Vote recorded successfully.',
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }

    const isDup = isDuplicateKeyError(err);
    const isConflict = isWriteConflictError(err);

    if (isDup || isConflict) {
      const voterAlreadyPersisted = isDup
        ? true
        : Boolean(await VoterIdentity.exists({ googleSubHash }));

      if (voterAlreadyPersisted) {
        await recordAuditLog({
          actorRole: 'voter',
          action: 'VOTE_REJECTED_CONCURRENT_DUPLICATE',
          targetType: 'Influencer',
          targetId: influencer._id.toString(),
          outcome: 'blocked',
          metadata: { reason: 'CONCURRENT_OR_DUPLICATE_IDENTITY' },
          ipHash,
        });
        throw new AppError(
          'One vote per voter is allowed across the entire event.',
          409,
          'ALREADY_VOTED'
        );
      }

      throw new AppError(
        'High voting concurrency prevented recording your vote. Please retry immediately.',
        503,
        'VOTE_CONFLICT_RETRY'
      );
    }

    throw err;
  }
}

export async function reviewVoteDecision(params: {
  voteId: string;
  decision: 'approved' | 'rejected';
  expectedStatus?: VoteReviewStatus | undefined;
  adminId: string;
  reason?: string | undefined;
  ipHash: string | null;
}) {
  const { voteId, decision, expectedStatus, adminId, reason, ipHash } = params;
  if (!mongoose.isValidObjectId(voteId)) {
    throw new AppError('Invalid vote ID.', 400, 'INVALID_ID');
  }
  if (!mongoose.isValidObjectId(adminId)) {
    throw new AppError('Invalid administrator ID.', 400, 'INVALID_ID');
  }

  const trimmedReason = reason?.trim() || null;
  if (decision === 'rejected' && (!trimmedReason || trimmedReason.length < 3)) {
    throw new AppError(
      'A rejection reason of at least 3 characters is required.',
      400,
      'REVIEW_REASON_REQUIRED'
    );
  }

  const initialSnapshot = await Vote.findById(voteId)
    .select('influencerId influencerNameSnapshot reviewStatus riskLevel riskScore ipDistinctAccounts24h installDistinctAccounts24h reviewedAt reviewReason deletedAt')
    .lean();

  if (!initialSnapshot) {
    throw new AppError('Vote record not found.', 404, 'VOTE_NOT_FOUND');
  }
  if (initialSnapshot.deletedAt !== null) {
    throw new AppError(
      'Archived/deleted votes cannot be reviewed.',
      400,
      'CANNOT_REVIEW_DELETED_VOTE'
    );
  }

  const currentStatus: VoteReviewStatus = initialSnapshot.reviewStatus ?? 'approved';
  if (expectedStatus && expectedStatus !== currentStatus) {
    throw new AppError(
      `Vote review state changed concurrently (currently '${currentStatus}'). Please refresh and retry.`,
      409,
      'REVIEW_CONFLICT'
    );
  }

  if (currentStatus === decision) {
    const infDoc = await Influencer.findById(initialSnapshot.influencerId)
      .select('voteCount')
      .lean();
    return {
      id: voteId,
      influencerId: initialSnapshot.influencerId.toString(),
      influencerName: initialSnapshot.influencerNameSnapshot,
      reviewStatus: currentStatus,
      riskLevel: initialSnapshot.riskLevel ?? 'normal',
      reviewedAt: initialSnapshot.reviewedAt
        ? initialSnapshot.reviewedAt.toISOString()
        : null,
      reviewReason: initialSnapshot.reviewReason ?? null,
      influencerVoteCount: infDoc?.voteCount ?? 0,
      unchanged: true,
    };
  }

  const expectedPrevStatus = expectedStatus ?? currentStatus;
  const now = new Date();
  const adminObjId = new mongoose.Types.ObjectId(adminId);

  const voteCasFilter: Record<string, unknown> =
    expectedPrevStatus === 'approved'
      ? {
          _id: voteId,
          deletedAt: null,
          $or: [
            { reviewStatus: 'approved' },
            { reviewStatus: mongoose.trusted({ $exists: false }) },
            { reviewStatus: null },
          ],
        }
      : {
          _id: voteId,
          deletedAt: null,
          reviewStatus: expectedPrevStatus,
        };

  let result;
  try {
    result = await runInTransaction(async (session) => {
      const updatedVote = await Vote.findOneAndUpdate(
        voteCasFilter,
        {
          $set: {
            reviewStatus: decision,
            reviewedByAdminId: adminObjId,
            reviewedAt: now,
            reviewReason: trimmedReason,
          },
        },
        { returnDocument: 'after', session }
      );

      if (!updatedVote) {
        const latest = await Vote.findById(voteId)
          .select('deletedAt reviewStatus')
          .session(session)
          .lean();
        if (!latest) {
          throw new AppError('Vote record not found.', 404, 'VOTE_NOT_FOUND');
        }
        if (latest.deletedAt !== null) {
          throw new AppError(
            'Archived/deleted votes cannot be reviewed.',
            400,
            'CANNOT_REVIEW_DELETED_VOTE'
          );
        }
        throw new AppError(
          'This vote was reviewed concurrently by another action. Please refresh before retrying.',
          409,
          'REVIEW_CONFLICT'
        );
      }

      if (updatedVote.deviceRecordId) {
        await DeviceRiskRecord.updateOne(
          { _id: updatedVote.deviceRecordId },
          { $set: { reviewStatus: decision } },
          { session }
        );
      }

      const wasCounted = expectedPrevStatus === 'approved';
      const willCount = decision === 'approved';

      let refreshedInfluencer: { voteCount: number } | null = null;
      if (!wasCounted && willCount) {
        refreshedInfluencer = await Influencer.findOneAndUpdate(
          { _id: updatedVote.influencerId },
          { $inc: { voteCount: 1 } },
          { returnDocument: 'after', session }
        )
          .select('voteCount')
          .lean();
        if (!refreshedInfluencer) {
          throw new AppError(
            'Associated participant record not found.',
            404,
            'INFLUENCER_NOT_FOUND'
          );
        }
      } else if (wasCounted && !willCount) {
        refreshedInfluencer = await Influencer.findOneAndUpdate(
          { _id: updatedVote.influencerId, voteCount: mongoose.trusted({ $gte: 1 }) },
          { $inc: { voteCount: -1 } },
          { returnDocument: 'after', session }
        )
          .select('voteCount')
          .lean();
        if (!refreshedInfluencer) {
          refreshedInfluencer = await Influencer.findById(updatedVote.influencerId)
            .select('voteCount')
            .session(session)
            .lean();
          if (!refreshedInfluencer) {
            throw new AppError(
              'Associated participant record not found.',
              404,
              'INFLUENCER_NOT_FOUND'
            );
          }
        }
      } else {
        refreshedInfluencer = await Influencer.findById(updatedVote.influencerId)
          .select('voteCount')
          .session(session)
          .lean();
      }

      return {
        vote: updatedVote,
        previousStatus: expectedPrevStatus,
        influencerVoteCount: refreshedInfluencer?.voteCount ?? 0,
      };
    });
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    if (isWriteConflictError(err)) {
      throw new AppError(
        'This vote was reviewed concurrently by another action. Please refresh and retry.',
        409,
        'REVIEW_CONFLICT'
      );
    }
    throw err;
  }

  await recordAuditLog({
    actorId: adminId,
    actorRole: 'admin',
    action:
      decision === 'approved' ? 'VOTE_REVIEW_APPROVED' : 'VOTE_REVIEW_REJECTED',
    targetType: 'Vote',
    targetId: result.vote._id.toString(),
    outcome: 'success',
    metadata: {
      previousStatus: result.previousStatus,
      newStatus: decision,
      influencerId: result.vote.influencerId.toString(),
      riskLevel: result.vote.riskLevel ?? 'normal',
      riskScore: result.vote.riskScore ?? 0,
      ipDistinctAccounts24h: result.vote.ipDistinctAccounts24h ?? 1,
      installDistinctAccounts24h: result.vote.installDistinctAccounts24h ?? 1,
      reason: trimmedReason,
    },
    ipHash,
  });

  return {
    id: result.vote._id.toString(),
    influencerId: result.vote.influencerId.toString(),
    influencerName: result.vote.influencerNameSnapshot,
    reviewStatus: result.vote.reviewStatus,
    riskLevel: result.vote.riskLevel ?? 'normal',
    reviewedAt: result.vote.reviewedAt ? result.vote.reviewedAt.toISOString() : null,
    reviewReason: result.vote.reviewReason ?? null,
    influencerVoteCount: result.influencerVoteCount,
    unchanged: false,
  };
}
