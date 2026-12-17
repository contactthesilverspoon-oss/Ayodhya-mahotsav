import jwt from 'jsonwebtoken';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';
import { Admin } from '../models/Admin.js';
import { Mediator } from '../models/Mediator.js';
import { verifyPassword } from '../utils/crypto.js';
import { normalizeEmail } from '../utils/sanitize.js';
import { recordAuditLog } from './audit.service.js';
import type { VerifiedGoogleIdentity } from './googleAuth.service.js';

export const STAFF_COOKIE_NAME = 'am_staff_session';
export const VOTER_COOKIE_NAME = 'am_voter_session';

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

export type StaffRole = 'admin' | 'mediator';

export interface StaffTokenPayload {
  sub: string;
  role: StaffRole;
  tv: number;
}

export interface VoterTokenPayload {
  sub: string;
  email: string;
  name: string;
}

export function getAuthCookieOptions(isProduction: boolean, maxAgeMs: number) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: (isProduction ? 'none' : 'lax') as 'none' | 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function signStaffSessionToken(
  payload: StaffTokenPayload,
  env: AppEnv
): string {
  return jwt.sign(payload, env.staffJwtSecret, {
    expiresIn: '8h',
    issuer: 'ayodhya-mahotsav-api',
    audience: 'staff',
  });
}

export function verifyStaffSessionToken(
  token: string,
  env: AppEnv
): StaffTokenPayload {
  try {
    const decoded = jwt.verify(token, env.staffJwtSecret, {
      issuer: 'ayodhya-mahotsav-api',
      audience: 'staff',
    }) as Partial<StaffTokenPayload>;

    if (
      typeof decoded.sub !== 'string' ||
      (decoded.role !== 'admin' && decoded.role !== 'mediator') ||
      typeof decoded.tv !== 'number'
    ) {
      throw new AppError('Invalid authentication session.', 401, 'INVALID_SESSION');
    }

    return {
      sub: decoded.sub,
      role: decoded.role,
      tv: decoded.tv,
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError('Authentication required.', 401, 'UNAUTHENTICATED');
  }
}

export function signVoterSessionToken(
  identity: VerifiedGoogleIdentity,
  env: AppEnv
): string {
  const payload: VoterTokenPayload = {
    sub: identity.sub,
    email: identity.email,
    name: identity.name,
  };
  return jwt.sign(payload, env.voterJwtSecret, {
    expiresIn: '2h',
    issuer: 'ayodhya-mahotsav-api',
    audience: 'voter',
  });
}

export function verifyVoterSessionToken(
  token: string,
  env: AppEnv
): VoterTokenPayload {
  try {
    const decoded = jwt.verify(token, env.voterJwtSecret, {
      issuer: 'ayodhya-mahotsav-api',
      audience: 'voter',
    }) as Partial<VoterTokenPayload>;

    if (
      typeof decoded.sub !== 'string' ||
      typeof decoded.email !== 'string' ||
      typeof decoded.name !== 'string'
    ) {
      throw new AppError('Invalid voter session.', 401, 'INVALID_VOTER_SESSION');
    }

    return {
      sub: decoded.sub,
      email: decoded.email,
      name: decoded.name,
    };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw new AppError('Google sign-in is required to vote.', 401, 'VOTER_UNAUTHENTICATED');
  }
}

export async function loginStaff(params: {
  email: string;
  password: string;
  env: AppEnv;
  ipHash: string | null;
}) {
  const normalizedEmail = normalizeEmail(params.email);
  const now = new Date();

  const admin = await Admin.findOne({ email: normalizedEmail }).select('+passwordHash');
  const mediator = admin
    ? null
    : await Mediator.findOne({ email: normalizedEmail, deletedAt: null }).select(
        '+passwordHash'
      );

  const account = admin ?? mediator;
  const role: StaffRole = admin ? 'admin' : 'mediator';

  if (!account) {
    await recordAuditLog({
      actorRole: 'system',
      action: 'STAFF_LOGIN_FAILED',
      outcome: 'failure',
      metadata: { reason: 'ACCOUNT_NOT_FOUND', email: normalizedEmail },
      ipHash: params.ipHash,
    });
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  if (!account.isActive) {
    await recordAuditLog({
      actorId: account._id.toString(),
      actorRole: role,
      action: 'STAFF_LOGIN_BLOCKED',
      outcome: 'blocked',
      metadata: { reason: 'ACCOUNT_INACTIVE' },
      ipHash: params.ipHash,
    });
    throw new AppError('Account is deactivated.', 403, 'ACCOUNT_INACTIVE');
  }

  if (account.lockedUntil && account.lockedUntil.getTime() > now.getTime()) {
    await recordAuditLog({
      actorId: account._id.toString(),
      actorRole: role,
      action: 'STAFF_LOGIN_BLOCKED',
      outcome: 'blocked',
      metadata: { reason: 'ACCOUNT_LOCKED' },
      ipHash: params.ipHash,
    });
    throw new AppError(
      'Too many failed login attempts. Account is temporarily locked.',
      423,
      'ACCOUNT_LOCKED'
    );
  }

  const passwordValid = await verifyPassword(params.password, account.passwordHash);
  if (!passwordValid) {
    const nextFailedCount = account.failedLoginAttempts + 1;
    const lockedUntil =
      nextFailedCount >= MAX_FAILED_LOGINS
        ? new Date(now.getTime() + LOCKOUT_MS)
        : null;

    account.failedLoginAttempts = nextFailedCount;
    account.lockedUntil = lockedUntil;
    await account.save();

    await recordAuditLog({
      actorId: account._id.toString(),
      actorRole: role,
      action: 'STAFF_LOGIN_FAILED',
      outcome: 'failure',
      metadata: {
        failedAttempts: nextFailedCount,
        locked: Boolean(lockedUntil),
      },
      ipHash: params.ipHash,
    });

    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  account.failedLoginAttempts = 0;
  account.lockedUntil = null;
  account.lastLoginAt = now;
  await account.save();

  const token = signStaffSessionToken(
    {
      sub: account._id.toString(),
      role,
      tv: account.tokenVersion,
    },
    params.env
  );

  await recordAuditLog({
    actorId: account._id.toString(),
    actorRole: role,
    action: role === 'admin' ? 'ADMIN_LOGIN_SUCCESS' : 'MEDIATOR_LOGIN_SUCCESS',
    targetType: role === 'admin' ? 'Admin' : 'Mediator',
    targetId: account._id.toString(),
    outcome: 'success',
    ipHash: params.ipHash,
  });

  return {
    token,
    user: {
      id: account._id.toString(),
      name: account.name,
      email: account.email,
      role,
    },
  };
}
