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
import { Vote } from '../models/Vote.js';
import { VoterIdentity } from '../models/VoterIdentity.js';
import { hmacSha256 } from '../utils/crypto.js';
import { normalizeEmail } from '../utils/sanitize.js';
import { recordAuditLog } from './audit.service.js';
import type { VoterTokenPayload } from './auth.service.js';
import {
  evaluateAndRecordDeviceRisk,
  type ClientRiskSignals,
  type InstallCookieContext,
} from './deviceRisk.service.js';
import { assertVotingOpen } from './event.service.js';
import type { TurnstileVerifier } from './turnstile.service.js';

export interface SubmitVoteParams {
  env: AppEnv;
  voter: VoterTokenPayload;
  influencerSlug: string;
  turnstileToken: string;
  remoteIp: string;
  installContext: InstallCookieContext;
  clientSignals?: ClientRiskSignals;
  turnstileVerifier: TurnstileVerifier;
  now?: Date;
}

export async function getVoterEligibilityStatus(
  env: AppEnv,
  googleSub: string
): Promise<{ hasVoted: boolean; votedAt: string | null }> {
  const googleSubHash = hmacSha256(env.voterIdentityHmacSecret, googleSub);
  const existing = await VoterIdentity.findOne({ googleSubHash })
    .select('hasVoted votedAt')
    .lean();

  if (!existing) {
    return { hasVoted: false, votedAt: null };
  }

  return {
    hasVoted: existing.hasVoted,
    votedAt: existing.votedAt.toISOString(),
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
    now = new Date(),
  } = params;

  const ipHash = hmacSha256(env.ipHashSalt, remoteIp || 'unknown');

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

  // 4. Derive HMAC-protected global Google sub identifier.
  const googleSubHash = hmacSha256(env.voterIdentityHmacSecret, voter.sub);
  const emailHash = hmacSha256(
    env.voterIdentityHmacSecret,
    normalizeEmail(voter.email)
  );

  // 5. Fast pre-check (database unique constraints remain authoritative for concurrency).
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

  // 6. Evaluate device risk signals (logged for monitoring; never blocks solely on similarity).
  const deviceRisk = await evaluateAndRecordDeviceRisk({
    env,
    installContext,
    ...(clientSignals ? { clientSignals } : {}),
    remoteIp,
    influencerId: influencer._id,
  });

  // 7. Persist permanent voter identity ledger + vote + atomic counter inside transaction.
  const voterIdentityId = new mongoose.Types.ObjectId();
  const voteId = new mongoose.Types.ObjectId();
  const votedAt = new Date();

  try {
    const persistedVote = await runInTransaction(async (session) => {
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
            googleSubHash,
            voterName: voter.name.trim(),
            voterEmail: normalizeEmail(voter.email),
            influencerId: influencer._id,
            influencerNameSnapshot: influencer.fullName,
            deviceRecordId: deviceRisk.recordId,
            turnstileVerifiedAt: votedAt,
            votedAt,
          },
        ],
        { session }
      );

      const updatedInfluencer = await Influencer.findOneAndUpdate(
        {
          _id: influencer._id,
          approvalStatus: 'approved',
          isActive: true,
          publicLinkActive: true,
          deletedAt: null,
        },
        { $inc: { voteCount: 1 } },
        { returnDocument: 'after', session }
      );

      if (!updatedInfluencer) {
        throw new AppError(
          'This creator profile is no longer open for voting.',
          403,
          'INFLUENCER_NOT_APPROVED'
        );
      }

      await DeviceRiskRecord.updateOne(
        { _id: deviceRisk.recordId },
        { $set: { voterIdentityId } },
        { session }
      );

      return voteDoc!;
    });

    return {
      voteId: persistedVote._id.toString(),
      influencerSlug: influencer.slug,
      influencerName: influencer.fullName,
      votedAt: persistedVote.votedAt.toISOString(),
    };
  } catch (err) {
    if (isDuplicateKeyError(err) || isWriteConflictError(err)) {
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

    throw err;
  }
}
