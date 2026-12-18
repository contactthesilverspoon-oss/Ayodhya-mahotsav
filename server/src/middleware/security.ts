import crypto from 'node:crypto';
import net from 'node:net';
import cors from 'cors';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppEnv } from '../config/env.js';
import { AppError } from './errorHandler.js';
import {
  generateRandomToken,
  hmacSha256,
  normalizeIpAddress,
  signToken,
  timingSafeEqualHex,
  verifySignedToken,
} from '../utils/crypto.js';
import { assertSafePayload } from '../utils/sanitize.js';

export const CSRF_COOKIE_NAME = 'am_csrf_secret';

export function createHelmetMiddleware(): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  });
}

export function createCorsMiddleware(allowedOrigins: string[]): RequestHandler {
  const allowSet = new Set(allowedOrigins);

  return cors({
    origin(requestOrigin, callback) {
      // Allow requests without an Origin header (curl, server-to-server, uptime checks).
      if (!requestOrigin) {
        callback(null, true);
        return;
      }

      const normalized = requestOrigin.replace(/\/+$/, '');
      if (allowSet.has(normalized)) {
        callback(null, true);
        return;
      }

      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
    maxAge: 600,
  });
}

export function resolveTrustedClientIp(req: Request, env?: AppEnv): string {
  const baseIp = normalizeIpAddress(req.ip);
  if (!env?.netlifyProxySecret) {
    return baseIp;
  }

  const signedHeader = req.header('x-nf-sign');
  if (typeof signedHeader !== 'string' || signedHeader.length === 0) {
    return baseIp;
  }

  try {
    const verified = jwt.verify(signedHeader, env.netlifyProxySecret, {
      algorithms: ['HS256'],
    });

    if (typeof verified !== 'object' || verified === null) {
      return baseIp;
    }

    const claims = verified as { iss?: unknown; site_url?: unknown };
    if (claims.iss !== undefined && claims.iss !== 'netlify') {
      return baseIp;
    }

    if (claims.site_url !== undefined) {
      const rawSiteUrl = String(claims.site_url).trim().replace(/\/+$/, '');
      if (
        rawSiteUrl.length > 0 &&
        env.allowedOrigins.length > 0 &&
        !env.allowedOrigins.includes(rawSiteUrl)
      ) {
        return baseIp;
      }
    }

    const nfClientIp = req.header('x-nf-client-connection-ip')?.trim();
    if (nfClientIp && net.isIP(nfClientIp) !== 0) {
      return normalizeIpAddress(nfClientIp);
    }

    // Verified Netlify signed fallback when x-nf-client-connection-ip is omitted:
    // take strictly the hop preceding Express's trusted upstream proxy hop(s).
    const rawXff = req.header('x-forwarded-for');
    if (rawXff && env.trustProxy >= 1) {
      const hops = rawXff
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const netlifyClientHopIdx = hops.length - 1 - env.trustProxy;
      const candidate = netlifyClientHopIdx >= 0 ? hops[netlifyClientHopIdx] : undefined;
      if (candidate && net.isIP(candidate) !== 0) {
        return normalizeIpAddress(candidate);
      }
    }
  } catch {
    return baseIp;
  }

  return baseIp;
}

export function createBaseApiLimiter(env?: AppEnv): RequestHandler {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    skip: (req) => req.path === '/health',
    keyGenerator: (req) => ipKeyGenerator(resolveTrustedClientIp(req, env), 56),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests from this IP. Please try again shortly.',
      },
    },
  });
}

export function createAuthRateLimiter(env?: AppEnv): RequestHandler {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    keyGenerator: (req) => ipKeyGenerator(resolveTrustedClientIp(req, env), 56),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'AUTH_RATE_LIMIT_EXCEEDED',
        message: 'Too many authentication or code attempts. Please wait and try again.',
      },
    },
  });
}

export function createVoteRateLimiter(env?: AppEnv): RequestHandler {
  return rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 25,
    keyGenerator: (req) => ipKeyGenerator(resolveTrustedClientIp(req, env), 56),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'VOTE_RATE_LIMIT_EXCEEDED',
        message: 'Too many vote requests from this network. Please wait a few minutes.',
      },
    },
  });
}

export function createRegistrationRateLimiter(env?: AppEnv): RequestHandler {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    keyGenerator: (req) => ipKeyGenerator(resolveTrustedClientIp(req, env), 56),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      ok: false,
      error: {
        code: 'REGISTRATION_RATE_LIMIT_EXCEEDED',
        message: 'Too many registration requests right now. Please wait a few minutes and retry.',
      },
    },
  });
}

export function noSqlSanitizeMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  try {
    if (req.body && typeof req.body === 'object') {
      assertSafePayload(req.body, 'body');
    }
    if (req.params && typeof req.params === 'object') {
      assertSafePayload(req.params, 'params');
    }
    if (req.query && typeof req.query === 'object') {
      assertSafePayload(req.query, 'query');
    }
    next();
  } catch (err) {
    next(err);
  }
}

export function issueCsrfToken(res: Response, env: AppEnv): string {
  const nonce = generateRandomToken(24);
  const signedToken = signToken(nonce, env.csrfSecret);

  res.cookie(CSRF_COOKIE_NAME, signedToken, {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: 12 * 60 * 60 * 1000,
  });

  return signedToken;
}

export function createCsrfMiddleware(env: AppEnv): RequestHandler {
  const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

  return (req: Request, _res: Response, next: NextFunction) => {
    if (safeMethods.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const cookieRaw = (req.cookies as Record<string, unknown> | undefined)?.[
      CSRF_COOKIE_NAME
    ];
    const headerRaw = req.header('x-csrf-token');

    if (typeof cookieRaw !== 'string' || typeof headerRaw !== 'string') {
      next(
        new AppError(
          'Missing CSRF verification token.',
          403,
          'CSRF_TOKEN_MISSING'
        )
      );
      return;
    }

    const cookieNonce = verifySignedToken(cookieRaw, env.csrfSecret);
    const headerNonce = verifySignedToken(headerRaw, env.csrfSecret);

    if (
      !cookieNonce ||
      !headerNonce ||
      !timingSafeEqualHex(
        crypto.createHash('sha256').update(cookieNonce).digest('hex'),
        crypto.createHash('sha256').update(headerNonce).digest('hex')
      )
    ) {
      next(
        new AppError(
          'Invalid or expired CSRF token.',
          403,
          'CSRF_TOKEN_INVALID'
        )
      );
      return;
    }

    next();
  };
}

export function createIpHashMiddleware(env: AppEnv): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const trustedIp = resolveTrustedClientIp(req, env);
    req.trustedClientIp = trustedIp;
    req.ipHash = hmacSha256(env.ipHashSalt, trustedIp);
    next();
  };
}
