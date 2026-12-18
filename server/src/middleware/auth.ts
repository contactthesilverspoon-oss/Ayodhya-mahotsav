import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppEnv } from '../config/env.js';
import { Admin } from '../models/Admin.js';
import { Mediator } from '../models/Mediator.js';
import {
  CREATOR_AUTH_COOKIE_NAME,
  CREATOR_CODE_COOKIE_NAME,
  STAFF_COOKIE_NAME,
  VOTER_COOKIE_NAME,
  type CreatorAuthSessionPayload,
  type CreatorCodeSessionPayload,
  type StaffRole,
  type VoterTokenPayload,
  verifyCreatorAuthSessionToken,
  verifyCreatorCodeSessionToken,
  verifyStaffSessionToken,
  verifyVoterSessionToken,
} from '../services/auth.service.js';
import { RegistrationAccessCode } from '../models/RegistrationAccessCode.js';
import { AppError } from './errorHandler.js';

export interface AuthenticatedStaffUser {
  id: string;
  role: StaffRole;
  email: string;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      ipHash?: string;
      trustedClientIp?: string;
      staffUser?: AuthenticatedStaffUser;
      voter?: VoterTokenPayload;
      creatorCodeSession?: CreatorCodeSessionPayload;
      creatorAuthSession?: CreatorAuthSessionPayload;
    }
  }
}

export function requireStaffAuth(
  env: AppEnv,
  allowedRoles: StaffRole[]
): RequestHandler {
  const roleSet = new Set<StaffRole>(allowedRoles);

  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = (req.cookies as Record<string, unknown> | undefined)?.[
        STAFF_COOKIE_NAME
      ];
      if (typeof token !== 'string' || token.length === 0) {
        throw new AppError('Authentication required.', 401, 'UNAUTHENTICATED');
      }

      const payload = verifyStaffSessionToken(token, env);
      if (!roleSet.has(payload.role)) {
        throw new AppError(
          'You do not have permission to perform this action.',
          403,
          'FORBIDDEN'
        );
      }

      const account =
        payload.role === 'admin'
          ? await Admin.findById(payload.sub)
              .select('email name isActive tokenVersion')
              .lean()
          : await Mediator.findOne({ _id: payload.sub, deletedAt: null })
              .select('email name isActive tokenVersion')
              .lean();

      if (!account || !account.isActive || account.tokenVersion !== payload.tv) {
        throw new AppError(
          'Session is no longer valid. Please sign in again.',
          401,
          'SESSION_REVOKED'
        );
      }

      req.staffUser = {
        id: account._id.toString(),
        role: payload.role,
        email: account.email,
        name: account.name,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireVoterAuth(env: AppEnv): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = (req.cookies as Record<string, unknown> | undefined)?.[
        VOTER_COOKIE_NAME
      ];
      if (typeof token !== 'string' || token.length === 0) {
        throw new AppError(
          'Google sign-in is required before voting.',
          401,
          'VOTER_UNAUTHENTICATED'
        );
      }

      req.voter = verifyVoterSessionToken(token, env);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export async function assertBoundCodeActiveInDb(
  codeId: string,
  codeHash: string
): Promise<void> {
  const codeDoc = await RegistrationAccessCode.findOne({
    _id: codeId,
    deletedAt: null,
  })
    .select('+codeHash status expiresAt')
    .lean();

  if (!codeDoc || codeDoc.codeHash !== codeHash) {
    throw new AppError(
      'Invalid registration access code session.',
      403,
      'REGISTRATION_CODE_REQUIRED'
    );
  }
  if (codeDoc.status === 'revoked') {
    throw new AppError(
      'This registration access code has been revoked.',
      403,
      'ACCESS_CODE_REVOKED'
    );
  }
  if (codeDoc.status === 'redeemed') {
    throw new AppError(
      'This registration access code has already been used.',
      409,
      'ACCESS_CODE_REDEEMED'
    );
  }
  if (codeDoc.expiresAt.getTime() <= Date.now()) {
    throw new AppError(
      'This registration access code has expired.',
      410,
      'ACCESS_CODE_EXPIRED'
    );
  }
}

export function requireCreatorCodeSession(env: AppEnv): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const codeToken = (req.cookies as Record<string, unknown> | undefined)?.[
        CREATOR_CODE_COOKIE_NAME
      ];
      if (typeof codeToken !== 'string' || codeToken.length === 0) {
        throw new AppError(
          'Access code verification is required before continuing.',
          403,
          'REGISTRATION_CODE_REQUIRED'
        );
      }

      const codeSession = verifyCreatorCodeSessionToken(codeToken, env);
      await assertBoundCodeActiveInDb(codeSession.codeId, codeSession.codeHash);

      req.creatorCodeSession = codeSession;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireCreatorVerifiedAndAuthenticated(env: AppEnv): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const cookies = req.cookies as Record<string, unknown> | undefined;
      const codeToken = cookies?.[CREATOR_CODE_COOKIE_NAME];
      if (typeof codeToken !== 'string' || codeToken.length === 0) {
        throw new AppError(
          'Access code verification is required before registration.',
          403,
          'REGISTRATION_CODE_REQUIRED'
        );
      }

      const codeSession = verifyCreatorCodeSessionToken(codeToken, env);
      await assertBoundCodeActiveInDb(codeSession.codeId, codeSession.codeHash);

      const authToken = cookies?.[CREATOR_AUTH_COOKIE_NAME];
      if (typeof authToken !== 'string' || authToken.length === 0) {
        throw new AppError(
          'Participant sign-in is required after access code verification.',
          401,
          'REGISTRATION_AUTH_REQUIRED'
        );
      }

      const authSession = verifyCreatorAuthSessionToken(authToken, env);
      if (
        authSession.codeId !== codeSession.codeId ||
        authSession.codeHash !== codeSession.codeHash
      ) {
        throw new AppError(
          'Authenticated session does not match verified registration access code.',
          403,
          'ACCESS_CODE_REASSIGNMENT_BLOCKED'
        );
      }

      req.creatorCodeSession = codeSession;
      req.creatorAuthSession = authSession;
      next();
    } catch (err) {
      next(err);
    }
  };
}
