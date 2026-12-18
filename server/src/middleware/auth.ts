import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppEnv } from '../config/env.js';
import { Admin } from '../models/Admin.js';
import { Mediator } from '../models/Mediator.js';
import {
  STAFF_COOKIE_NAME,
  VOTER_COOKIE_NAME,
  type StaffRole,
  type VoterTokenPayload,
  verifyStaffSessionToken,
  verifyVoterSessionToken,
} from '../services/auth.service.js';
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
