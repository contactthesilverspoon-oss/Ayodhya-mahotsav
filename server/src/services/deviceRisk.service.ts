import mongoose, { type Types } from 'mongoose';
import type { Request, Response } from 'express';
import type { AppEnv } from '../config/env.js';
import {
  DeviceRiskRecord,
  type DeviceRiskReviewStatus,
} from '../models/DeviceRiskRecord.js';
import {
  Vote,
  type VoteAnonymizerDecision,
  type VoteGeoDecision,
  type VoteReviewStatus,
  type VoteRiskLevel,
} from '../models/Vote.js';
import {
  generateRandomToken,
  hmacSha256,
  normalizeIpAddress,
  signToken,
  verifySignedToken,
} from '../utils/crypto.js';
import { recordAuditLog } from './audit.service.js';

export const INSTALL_COOKIE_NAME = 'am_install_id';
const RISK_FLAG_THRESHOLD = 50;

const RISK_TIER_ORDER: Record<VoteRiskLevel, number> = {
  normal: 0,
  suspicious: 1,
  high_risk: 2,
  critical: 3,
};

function maxRiskTier(a: VoteRiskLevel, b: VoteRiskLevel): VoteRiskLevel {
  return RISK_TIER_ORDER[a] >= RISK_TIER_ORDER[b] ? a : b;
}

export interface ClientRiskSignals {
  timezone?: string;
  language?: string;
  platform?: string;
  screenBucket?: string;
}

export interface InstallCookieContext {
  installId: string;
  wasMissing: boolean;
  wasTampered: boolean;
}

export function getInstallCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 365 * 24 * 60 * 60 * 1000,
  };
}

export function resolveOrIssueInstallCookie(
  req: Request,
  res: Response,
  env: AppEnv
): InstallCookieContext {
  const rawCookie = (req.cookies as Record<string, unknown> | undefined)?.[INSTALL_COOKIE_NAME];

  if (typeof rawCookie === 'string' && rawCookie.length > 0) {
    const verified = verifySignedToken(rawCookie, env.deviceHmacSecret);
    if (verified) {
      return {
        installId: verified,
        wasMissing: false,
        wasTampered: false,
      };
    }

    const freshId = generateRandomToken(24);
    res.cookie(
      INSTALL_COOKIE_NAME,
      signToken(freshId, env.deviceHmacSecret),
      getInstallCookieOptions(env.isProduction)
    );
    return {
      installId: freshId,
      wasMissing: false,
      wasTampered: true,
    };
  }

  const freshId = generateRandomToken(24);
  res.cookie(
    INSTALL_COOKIE_NAME,
    signToken(freshId, env.deviceHmacSecret),
    getInstallCookieOptions(env.isProduction)
  );
  return {
    installId: freshId,
    wasMissing: true,
    wasTampered: false,
  };
}

export function hashOptionalClientSignals(
  signals: ClientRiskSignals | undefined,
  secret: string
): string | null {
  if (!signals) {
    return null;
  }
  const normalized = {
    timezone: (signals.timezone ?? '').trim().slice(0, 64),
    language: (signals.language ?? '').trim().slice(0, 32),
    platform: (signals.platform ?? '').trim().slice(0, 48),
    screenBucket: (signals.screenBucket ?? '').trim().slice(0, 32),
  };

  if (
    !normalized.timezone &&
    !normalized.language &&
    !normalized.platform &&
    !normalized.screenBucket
  ) {
    return null;
  }

  return hmacSha256(secret, JSON.stringify(normalized));
}

export interface DeviceRiskGeoMetadata {
  geoCountryCode: string | null;
  geoDecision: VoteGeoDecision | null;
  anonymizerDecision: VoteAnonymizerDecision | null;
  geoCheckedAt: Date | null;
}

export interface EvaluateDeviceRiskParams {
  env: AppEnv;
  installContext: InstallCookieContext;
  clientSignals?: ClientRiskSignals;
  remoteIp: string;
  googleSubHash?: string;
  influencerId: Types.ObjectId;
  geoMetadata?: DeviceRiskGeoMetadata;
  now?: Date;
}

export interface EvaluatedDeviceRisk {
  recordId: Types.ObjectId;
  riskScore: number;
  riskLevel: VoteRiskLevel;
  riskSignals: string[];
  action: 'allow' | 'flag';
  reviewStatus: DeviceRiskReviewStatus;
  voteReviewStatus: VoteReviewStatus;
  ipHash: string;
  installIdHash: string;
  googleSubHash: string | null;
  ipDistinctAccounts24h: number;
  ipDistinctAccountsLifetime: number;
  installDistinctAccounts24h: number;
  geoCountryCode: string | null;
  geoDecision: VoteGeoDecision | null;
  anonymizerDecision: VoteAnonymizerDecision | null;
  geoCheckedAt: Date | null;
  documentPayload: {
    _id: Types.ObjectId;
    installIdHash: string;
    signalHash: string | null;
    ipHash: string;
    googleSubHash: string | null;
    riskScore: number;
    riskLevel: VoteRiskLevel;
    riskSignals: string[];
    action: 'allow' | 'flag';
    reviewStatus: DeviceRiskReviewStatus;
    ipDistinctAccounts24h: number;
    ipDistinctAccountsLifetime: number;
    installDistinctAccounts24h: number;
    geoCountryCode: string | null;
    geoDecision: VoteGeoDecision | null;
    anonymizerDecision: VoteAnonymizerDecision | null;
    geoCheckedAt: Date | null;
    influencerId: Types.ObjectId;
    expiresAt: Date;
  };
}

export interface RiskClassificationInput {
  env: AppEnv;
  installContext: InstallCookieContext;
  ipDistinctAccounts24h: number;
  ipDistinctAccountsLifetime: number;
  installDistinctAccounts24h: number;
  recentSignalCount: number;
}

export interface RiskClassificationResult {
  riskScore: number;
  riskLevel: VoteRiskLevel;
  riskSignals: string[];
  action: 'allow' | 'flag';
  reviewStatus: DeviceRiskReviewStatus;
  voteReviewStatus: VoteReviewStatus;
}

export function classifyVoteFraudRisk(
  input: RiskClassificationInput
): RiskClassificationResult {
  const {
    env,
    installContext,
    ipDistinctAccounts24h,
    ipDistinctAccountsLifetime,
    installDistinctAccounts24h,
    recentSignalCount,
  } = input;

  const {
    ipRiskNormalMax,
    ipRiskSuspiciousMax,
    ipRiskHighMax,
    installSwitchReviewThreshold,
    reviewOnSuspicious,
  } = env.fraudThresholds;

  let riskScore = 0;
  let ipTier: VoteRiskLevel = 'normal';
  let riskLevel: VoteRiskLevel = 'normal';
  const riskSignals: string[] = [];

  if (ipDistinctAccounts24h > ipRiskHighMax) {
    ipTier = 'critical';
    riskLevel = maxRiskTier(riskLevel, 'critical');
    riskScore += 85;
    riskSignals.push('IP_CRITICAL_ACCOUNT_CLUSTER');
  } else if (ipDistinctAccounts24h > ipRiskSuspiciousMax) {
    ipTier = 'high_risk';
    riskLevel = maxRiskTier(riskLevel, 'high_risk');
    riskScore += 65;
    riskSignals.push('IP_HIGH_RISK_ACCOUNT_CLUSTER');
  } else if (ipDistinctAccounts24h > ipRiskNormalMax) {
    ipTier = 'suspicious';
    riskLevel = maxRiskTier(riskLevel, 'suspicious');
    riskScore += 45;
    riskSignals.push('IP_SUSPICIOUS_ACCOUNT_CLUSTER');
  }

  if (ipDistinctAccountsLifetime > ipRiskHighMax) {
    riskScore += 20;
    riskSignals.push('IP_LIFETIME_CRITICAL_CLUSTER');
    riskLevel = maxRiskTier(riskLevel, 'high_risk');
  } else if (ipDistinctAccountsLifetime > ipRiskSuspiciousMax) {
    riskScore += 10;
    riskSignals.push('IP_LIFETIME_HIGH_DISTINCT_ACCOUNTS');
    riskLevel = maxRiskTier(riskLevel, 'suspicious');
  }

  if (installDistinctAccounts24h >= installSwitchReviewThreshold) {
    riskScore += 45;
    riskSignals.push('REPEATED_INSTALL_ID', 'REPEATED_ACCOUNT_SWITCHING');
    riskLevel = maxRiskTier(riskLevel, 'high_risk');
  } else if (installDistinctAccounts24h >= 2) {
    riskScore += 35;
    riskSignals.push('REPEATED_INSTALL_ID', 'SAME_DEVICE_MULTI_ACCOUNT_SWITCHING');
    riskLevel = maxRiskTier(riskLevel, 'suspicious');
    if (ipTier === 'suspicious') {
      riskScore += 15;
      riskSignals.push('SHARED_IP_AND_DEVICE_SWITCHING');
      riskLevel = maxRiskTier(riskLevel, 'high_risk');
    }
  }

  if (installContext.wasMissing) {
    riskScore += 15;
    riskSignals.push('MISSING_INSTALL_COOKIE');
  }

  if (installContext.wasTampered) {
    riskScore += 30;
    riskSignals.push('TAMPERED_INSTALL_COOKIE');
  }

  if (recentSignalCount >= 3) {
    riskScore += 20;
    riskSignals.push('REPEATED_BROWSER_SIGNAL_CLUSTER');
  }

  if (riskLevel === 'critical') {
    riskScore = Math.max(riskScore, 90);
  } else if (riskLevel === 'high_risk') {
    riskScore = Math.max(riskScore, 75);
  } else if (riskLevel === 'suspicious') {
    riskScore = Math.max(riskScore, RISK_FLAG_THRESHOLD);
  }

  riskScore = Math.min(100, riskScore);
  const action: 'allow' | 'flag' =
    riskLevel !== 'normal' || riskScore >= RISK_FLAG_THRESHOLD ? 'flag' : 'allow';

  if (action === 'flag' && riskLevel === 'normal') {
    riskLevel = 'suspicious';
  }

  const requiresReview =
    riskLevel === 'high_risk' ||
    riskLevel === 'critical' ||
    (reviewOnSuspicious && riskLevel === 'suspicious');

  return {
    riskScore,
    riskLevel,
    riskSignals,
    action,
    reviewStatus: requiresReview ? 'pending_review' : 'not_required',
    voteReviewStatus: requiresReview ? 'pending_review' : 'approved',
  };
}

export async function measureDistinctAccountCounts(params: {
  ipHash: string;
  installIdHash: string;
  googleSubHash?: string | null;
  window24h: Date;
}): Promise<{
  priorIpDistinct24h: number;
  priorIpDistinctLifetime: number;
  priorInstallDistinct24h: number;
  totalCommittedIpDistinct24h: number;
  totalCommittedIpDistinctLifetime: number;
  totalCommittedInstallDistinct24h: number;
}> {
  const { ipHash, installIdHash, googleSubHash, window24h } = params;

  const [
    voteIpSubs24h,
    voteIpSubsLifetime,
    voteInstallSubs24h,
    riskIpSubs24h,
    riskIpSubsLifetime,
    riskInstallSubs24h,
    legacyInstallVoterIds24h,
  ] = await Promise.all([
    Vote.distinct('googleSubHash', {
      ipHash,
      deletedAt: null,
      votedAt: mongoose.trusted({ $gte: window24h }),
    }) as Promise<string[]>,
    Vote.distinct('googleSubHash', {
      ipHash,
      deletedAt: null,
    }) as Promise<string[]>,
    Vote.distinct('googleSubHash', {
      installIdHash,
      deletedAt: null,
      votedAt: mongoose.trusted({ $gte: window24h }),
    }) as Promise<string[]>,
    DeviceRiskRecord.distinct('googleSubHash', {
      ipHash,
      googleSubHash: mongoose.trusted({ $ne: null }),
      createdAt: mongoose.trusted({ $gte: window24h }),
    }) as Promise<string[]>,
    DeviceRiskRecord.distinct('googleSubHash', {
      ipHash,
      googleSubHash: mongoose.trusted({ $ne: null }),
    }) as Promise<string[]>,
    DeviceRiskRecord.distinct('googleSubHash', {
      installIdHash,
      googleSubHash: mongoose.trusted({ $ne: null }),
      createdAt: mongoose.trusted({ $gte: window24h }),
    }) as Promise<string[]>,
    DeviceRiskRecord.distinct('voterIdentityId', {
      installIdHash,
      googleSubHash: null,
      voterIdentityId: mongoose.trusted({ $ne: null }),
      createdAt: mongoose.trusted({ $gte: window24h }),
    }) as Promise<Types.ObjectId[]>,
  ]);

  const ipSet24h = new Set<string>([...voteIpSubs24h, ...riskIpSubs24h]);
  const ipSetLifetime = new Set<string>([
    ...voteIpSubsLifetime,
    ...riskIpSubsLifetime,
  ]);
  const installSet24h = new Set<string>([
    ...voteInstallSubs24h,
    ...riskInstallSubs24h,
    ...legacyInstallVoterIds24h.map((id) => `legacy:${id.toString()}`),
  ]);

  const totalCommittedIpDistinct24h = ipSet24h.size;
  const totalCommittedIpDistinctLifetime = ipSetLifetime.size;
  const totalCommittedInstallDistinct24h = installSet24h.size;

  const priorIpSet24h = new Set(ipSet24h);
  const priorIpSetLifetime = new Set(ipSetLifetime);
  const priorInstallSet24h = new Set(installSet24h);
  if (googleSubHash) {
    priorIpSet24h.delete(googleSubHash);
    priorIpSetLifetime.delete(googleSubHash);
    priorInstallSet24h.delete(googleSubHash);
  }

  return {
    priorIpDistinct24h: priorIpSet24h.size,
    priorIpDistinctLifetime: priorIpSetLifetime.size,
    priorInstallDistinct24h: priorInstallSet24h.size,
    totalCommittedIpDistinct24h,
    totalCommittedIpDistinctLifetime,
    totalCommittedInstallDistinct24h,
  };
}

/**
 * Evaluates IP-level account clustering and browser installation correlation.
 * Never claims hardware-level uniqueness across browsers/incognito and never blocks
 * a legitimate voter solely on shared Wi-Fi/carrier IP or browser similarity.
 */
export async function computeDeviceRisk(
  params: EvaluateDeviceRiskParams
): Promise<EvaluatedDeviceRisk> {
  const {
    env,
    installContext,
    clientSignals,
    remoteIp,
    googleSubHash = null,
    influencerId,
    geoMetadata,
    now = new Date(),
  } = params;
  const window24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const normalizedIp = normalizeIpAddress(remoteIp);

  const installIdHash = hmacSha256(env.deviceHmacSecret, installContext.installId);
  const ipHash = hmacSha256(env.ipHashSalt, normalizedIp);
  const signalHash = hashOptionalClientSignals(clientSignals, env.deviceHmacSecret);

  const [distinctCounts, recentSignalCount] = await Promise.all([
    measureDistinctAccountCounts({
      ipHash,
      installIdHash,
      googleSubHash,
      window24h,
    }),
    signalHash
      ? DeviceRiskRecord.countDocuments({
          signalHash,
          voterIdentityId: mongoose.trusted({ $ne: null }),
          createdAt: mongoose.trusted({ $gte: window24h }),
        })
      : Promise.resolve(0),
  ]);

  const ipDistinctAccounts24h = distinctCounts.priorIpDistinct24h + 1;
  const ipDistinctAccountsLifetime = distinctCounts.priorIpDistinctLifetime + 1;
  const installDistinctAccounts24h = distinctCounts.priorInstallDistinct24h + 1;

  const classified = classifyVoteFraudRisk({
    env,
    installContext,
    ipDistinctAccounts24h,
    ipDistinctAccountsLifetime,
    installDistinctAccounts24h,
    recentSignalCount,
  });

  const expiresAt = new Date(
    now.getTime() + env.retentionDaysSecurityLogs * 24 * 60 * 60 * 1000
  );

  const recordId = new mongoose.Types.ObjectId();

  const geoCountryCode = geoMetadata?.geoCountryCode ?? null;
  const geoDecision = geoMetadata?.geoDecision ?? null;
  const anonymizerDecision = geoMetadata?.anonymizerDecision ?? null;
  const geoCheckedAt = geoMetadata?.geoCheckedAt ?? null;

  return {
    recordId,
    riskScore: classified.riskScore,
    riskLevel: classified.riskLevel,
    riskSignals: classified.riskSignals,
    action: classified.action,
    reviewStatus: classified.reviewStatus,
    voteReviewStatus: classified.voteReviewStatus,
    ipHash,
    installIdHash,
    googleSubHash,
    ipDistinctAccounts24h,
    ipDistinctAccountsLifetime,
    installDistinctAccounts24h,
    geoCountryCode,
    geoDecision,
    anonymizerDecision,
    geoCheckedAt,
    documentPayload: {
      _id: recordId,
      installIdHash,
      signalHash,
      ipHash,
      googleSubHash,
      riskScore: classified.riskScore,
      riskLevel: classified.riskLevel,
      riskSignals: classified.riskSignals,
      action: classified.action,
      reviewStatus: classified.reviewStatus,
      ipDistinctAccounts24h,
      ipDistinctAccountsLifetime,
      installDistinctAccounts24h,
      geoCountryCode,
      geoDecision,
      anonymizerDecision,
      geoCheckedAt,
      influencerId,
      expiresAt,
    },
  };
}

export async function recordDeviceRiskFlagAudit(
  risk: Pick<
    EvaluatedDeviceRisk,
    | 'recordId'
    | 'action'
    | 'riskScore'
    | 'riskLevel'
    | 'riskSignals'
    | 'voteReviewStatus'
    | 'ipDistinctAccounts24h'
    | 'ipDistinctAccountsLifetime'
    | 'installDistinctAccounts24h'
    | 'ipHash'
  > & { influencerId: Types.ObjectId }
): Promise<void> {
  if (risk.action !== 'flag') {
    return;
  }
  await recordAuditLog({
    actorRole: 'system',
    action:
      risk.voteReviewStatus === 'pending_review'
        ? 'VOTE_HELD_FOR_REVIEW'
        : 'SUSPICIOUS_VOTE_RISK',
    targetType: 'DeviceRiskRecord',
    targetId: risk.recordId.toString(),
    outcome: 'flagged',
    metadata: {
      riskScore: risk.riskScore,
      riskLevel: risk.riskLevel,
      reviewStatus: risk.voteReviewStatus,
      riskSignals: risk.riskSignals,
      ipDistinctAccounts24h: risk.ipDistinctAccounts24h,
      ipDistinctAccountsLifetime: risk.ipDistinctAccountsLifetime,
      installDistinctAccounts24h: risk.installDistinctAccounts24h,
      influencerId: risk.influencerId.toString(),
    },
    ipHash: risk.ipHash,
  });
}

export async function evaluateAndRecordDeviceRisk(
  params: EvaluateDeviceRiskParams
): Promise<EvaluatedDeviceRisk> {
  const evaluated = await computeDeviceRisk(params);
  await DeviceRiskRecord.create(evaluated.documentPayload);
  await recordDeviceRiskFlagAudit({
    ...evaluated,
    influencerId: evaluated.documentPayload.influencerId,
  });
  return evaluated;
}
