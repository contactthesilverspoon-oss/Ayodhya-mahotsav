import { clearTimeout, setTimeout } from 'node:timers';
import { AppError } from '../middleware/errorHandler.js';

export interface TurnstileVerifier {
  verify(token: string, remoteIp?: string): Promise<boolean>;
}

interface CloudflareVerifyResponse {
  success?: boolean;
  'error-codes'?: string[];
}

export class CloudflareTurnstileVerifier implements TurnstileVerifier {
  constructor(private readonly secretKey: string | undefined) {}

  async verify(token: string, remoteIp?: string): Promise<boolean> {
    if (!this.secretKey) {
      throw new AppError(
        'Cloudflare Turnstile is not configured on the server.',
        503,
        'TURNSTILE_UNCONFIGURED'
      );
    }

    const body = new URLSearchParams();
    body.set('secret', this.secretKey);
    body.set('response', token);
    if (remoteIp) {
      body.set('remoteip', remoteIp);
    }

    const controller = new AbortController();
    const timeout: NodeJS.Timeout = setTimeout(() => controller.abort(), 5000);

    try {
      const response = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: controller.signal,
        }
      );

      if (!response.ok) {
        return false;
      }

      const data = (await response.json()) as CloudflareVerifyResponse;
      return Boolean(data.success);
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }
}
