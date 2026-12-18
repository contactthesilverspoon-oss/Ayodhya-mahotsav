import { OAuth2Client } from 'google-auth-library';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

export interface GoogleTokenVerifier {
  verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity>;
  getAuthorizationUrl?(state: string): string;
  exchangeAuthorizationCode?(code: string): Promise<VerifiedGoogleIdentity>;
}

export class LiveGoogleTokenVerifier implements GoogleTokenVerifier {
  private readonly client: OAuth2Client | null;

  constructor(private readonly env: AppEnv) {
    if (env.googleClientId) {
      this.client = new OAuth2Client(
        env.googleClientId,
        env.googleClientSecret,
        env.googleCallbackUrl
      );
    } else {
      this.client = null;
    }
  }

  async verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
    if (!this.client || !this.env.googleClientId) {
      throw new AppError(
        'Google OAuth is not configured on the server.',
        503,
        'GOOGLE_OAUTH_UNCONFIGURED'
      );
    }

    let payload;
    try {
      const ticket = await this.client.verifyIdToken({
        idToken,
        audience: this.env.googleClientId,
      });
      payload = ticket.getPayload();
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(
        'Invalid or expired Google sign-in token. Please sign in again.',
        401,
        'INVALID_GOOGLE_TOKEN'
      );
    }

    if (!payload || !payload.sub || !payload.email) {
      throw new AppError('Invalid Google identity token payload.', 401, 'INVALID_GOOGLE_TOKEN');
    }

    if (!payload.email_verified) {
      throw new AppError(
        'Google account email must be verified before voting.',
        403,
        'GOOGLE_EMAIL_UNVERIFIED'
      );
    }

    return {
      sub: payload.sub,
      email: payload.email.toLowerCase(),
      name: (payload.name ?? payload.email.split('@')[0] ?? 'Voter').trim(),
      emailVerified: true,
    };
  }

  getAuthorizationUrl(state: string): string {
    if (!this.client || !this.env.googleClientId || !this.env.googleCallbackUrl) {
      throw new AppError(
        'Google OAuth redirect flow is not configured.',
        503,
        'GOOGLE_OAUTH_UNCONFIGURED'
      );
    }

    return this.client.generateAuthUrl({
      access_type: 'online',
      scope: ['openid', 'email', 'profile'],
      state,
      prompt: 'select_account',
    });
  }

  async exchangeAuthorizationCode(code: string): Promise<VerifiedGoogleIdentity> {
    if (!this.client || !this.env.googleClientSecret || !this.env.googleCallbackUrl) {
      throw new AppError(
        'Google OAuth client secret or callback URL is not configured.',
        503,
        'GOOGLE_OAUTH_UNCONFIGURED'
      );
    }

    let tokens;
    try {
      ({ tokens } = await this.client.getToken(code));
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(
        'Google OAuth code exchange failed. Please sign in again.',
        401,
        'INVALID_GOOGLE_TOKEN'
      );
    }

    if (!tokens.id_token) {
      throw new AppError('Google OAuth did not return an ID token.', 401, 'INVALID_GOOGLE_TOKEN');
    }

    return this.verifyIdToken(tokens.id_token);
  }
}
