import mongoose, { type Types } from 'mongoose';
import type { Request, Response } from 'express';
import type { AppEnv } from '../config/env.js';
import { DeviceRiskRecord } from '../models/DeviceRiskRecord.js';
import {
  generateRandomToken,
  hmacSha256,
  signToken,
  verifySignedToken,
} from '../utils/crypto.js';
import { recordAuditLog } from './audit.service.js';

export const INSTALL_COOKIE_NAME = 'am_install_id';
const RISK_FLAG_THRESHOLD = 50;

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
    sameSite: (isProduction ? 'none' : 'lax') as 'none' | 'lax',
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

export interface EvaluateDeviceRiskParams {
  env: AppEnv;
  installContext: InstallCookieContext;
  clientSignals?: ClientRiskSignals;
  remoteIp: string;
  influencerId: Types.ObjectId;
}

export interface EvaluatedDeviceRisk {
  recordId: Types.ObjectId;
  riskScore: number;
  riskSignals: string[];
  action: 'allow' | 'flag';
  documentPayload: {
    _id: Types.ObjectId;
    installIdHash: string;
    signalHash: string | null;
    ipHash: string;
    riskScore: number;
    riskSignals: string[];
    action: 'allow' | 'flag';
    influencerId: Types.ObjectId;
    expiresAt: Date;
  };
}

/**
 * Evaluates browser installation and probabilistic risk signals.
 * Never claims hardware-level uniqueness across browsers/incognito and never blocks
 * a legitimate voter solely on browser fingerprint similarity.
 */
export async function computeDeviceRisk(
  params: EvaluateDeviceRiskParams
): Promise<EvaluatedDeviceRisk> {
  const { env, installContext, clientSignals, remoteIp, influencerId } = params;
  const now = new Date();
  const window24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const window15m = new Date(now.getTime() - 15 * 60 * 1000);

  const installIdHash = hmacSha256(env.deviceHmacSecret, installContext.installId);
  const ipHash = hmacSha256(env.ipHashSalt, remoteIp || 'unknown');
  const signalHash = hashOptionalClientSignals(clientSignals, env.deviceHmacSecret);

  const [priorInstallVotes, recentIpCount, recentSignalCount] = await Promise.all([
    DeviceRiskRecord.countDocuments({
      installIdHash,
      voterIdentityId: mongoose.trusted({ $ne: null }),
      createdAt: mongoose.trusted({ $gte: window24h }),
    }),
    DeviceRiskRecord.countDocuments({
      ipHash,
      createdAt: mongoose.trusted({ $gte: window15m }),
    }),
    signalHash
      ? DeviceRiskRecord.countDocuments({
          signalHash,
          voterIdentityId: mongoose.trusted({ $ne: null }),
          createdAt: mongoose.trusted({ $gte: window24h }),
        })
      : Promise.resolve(0),
  ]);

  let riskScore = 0;
  const riskSignals: string[] = [];

  if (installContext.wasMissing) {
    riskScore += 15;
    riskSignals.push('MISSING_INSTALL_COOKIE');
  }

  if (installContext.wasTampered) {
    riskScore += 30;
    riskSignals.push('TAMPERED_INSTALL_COOKIE');
  }

  if (priorInstallVotes >= 1) {
    riskScore += 35;
    riskSignals.push('REPEATED_INSTALL_ID');
  }

  if (recentIpCount >= 5) {
    riskScore += 25;
    riskSignals.push('HIGH_IP_VELOCITY');
  }

  if (recentSignalCount >= 3) {
    riskScore += 20;
    riskSignals.push('REPEATED_BROWSER_SIGNAL_CLUSTER');
  }

  riskScore = Math.min(100, riskScore);
  const action: 'allow' | 'flag' = riskScore >= RISK_FLAG_THRESHOLD ? 'flag' : 'allow';

  const expiresAt = new Date(
    now.getTime() + env.retentionDaysSecurityLogs * 24 * 60 * 60 * 1000
  );

  const recordId = new mongoose.Types.ObjectId();

  return {
    recordId,
    riskScore,
    riskSignals,
    action,
    documentPayload: {
      _id: recordId,
      installIdHash,
      signalHash,
      ipHash,
      riskScore,
      riskSignals,
      action,
      influencerId,
      expiresAt,
    },
  };
}

export async function recordDeviceRiskFlagAudit(
  risk: EvaluatedDeviceRisk
): Promise<void> {
  if (risk.action !== 'flag') {
    return;
  }
  await recordAuditLog({
    actorRole: 'system',
    action: 'SUSPICIOUS_VOTE_RISK',
    targetType: 'DeviceRiskRecord',
    targetId: risk.recordId.toString(),
    outcome: 'flagged',
    metadata: {
      riskScore: risk.riskScore,
      riskSignals: risk.riskSignals,
      influencerId: risk.documentPayload.influencerId.toString(),
    },
    ipHash: risk.documentPayload.ipHash,
  });
}

export async function evaluateAndRecordDeviceRisk(
  params: EvaluateDeviceRiskParams
): Promise<EvaluatedDeviceRisk> {
  const evaluated = await computeDeviceRisk(params);
  await DeviceRiskRecord.create(evaluated.documentPayload);
  await recordDeviceRiskFlagAudit(evaluated);
  return evaluated;
}
