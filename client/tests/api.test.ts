import { describe, expect, it } from 'vitest';
import {
  apiClient,
  clearCachedCsrfToken,
  formatIstDateTime,
  getApiErrorCode,
  getApiErrorMessage,
  istDateEndIso,
  istDateStartIso,
} from '../src/lib/api';

describe('Stage 3 Client API & Formatting Helpers', () => {
  it('formats valid ISO timestamps in Asia/Kolkata and handles empty input', () => {
    expect(formatIstDateTime(null)).toBe('—');
    expect(formatIstDateTime('not-a-date')).toBe('—');
    const formatted = formatIstDateTime('2026-12-18T00:00:00+05:30');
    expect(formatted).toContain('2026');

    expect(istDateStartIso('2026-12-18')).toBe('2026-12-17T18:30:00.000Z');
    expect(istDateEndIso('2027-01-06')).toBe('2027-01-06T18:29:59.999Z');
    expect(istDateStartIso('invalid')).toBeUndefined();
  });

  it('extracts backend error messages and codes safely', () => {
    const fakeAxiosError = {
      isAxiosError: true,
      message: 'Request failed with status code 423',
      response: {
        status: 423,
        data: {
          ok: false,
          error: {
            code: 'ACCOUNT_LOCKED',
            message: 'Too many failed login attempts. Account is temporarily locked.',
          },
        },
      },
    };

    expect(getApiErrorCode(fakeAxiosError)).toBe('ACCOUNT_LOCKED');
    expect(getApiErrorMessage(fakeAxiosError)).toBe(
      'Too many failed login attempts. Account is temporarily locked.'
    );
    expect(getApiErrorMessage(new Error('Network timeout'))).toBe('Network timeout');
    expect(getApiErrorMessage('unknown', 'Fallback msg')).toBe('Fallback msg');
  });

  it('configures withCredentials=true and returns safe cookie guidance if CSRF fails after retry', async () => {
    expect(apiClient.defaults.withCredentials).toBe(true);
    clearCachedCsrfToken();

    const originalAdapter = apiClient.defaults.adapter;
    const seenHeaders: string[] = [];
    let csrfCalls = 0;

    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/auth/csrf') {
        csrfCalls += 1;
        return {
          data: { ok: true, csrfToken: `tok-${csrfCalls}` },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }

      seenHeaders.push(String(config.headers?.get?.('X-CSRF-Token') ?? ''));
      const errResponse = {
        data: {
          ok: false,
          error: {
            code: 'CSRF_TOKEN_MISSING',
            message: 'Missing CSRF verification token.',
          },
        },
        status: 403,
        statusText: 'Forbidden',
        headers: {},
        config,
      };
      const error = Object.assign(new Error('Request failed with status code 403'), {
        isAxiosError: true,
        config,
        response: errResponse,
      });
      throw error;
    };

    try {
      await expect(
        apiClient.post('/creators/validate-code', { accessCode: 'TEST-123' })
      ).rejects.toMatchObject({
        response: {
          status: 403,
          data: {
            error: {
              code: 'CSRF_TOKEN_MISSING',
              message: expect.stringContaining('Security verification cookie'),
            },
          },
        },
      });
      expect(csrfCalls).toBe(2);
      expect(seenHeaders).toEqual(['tok-1', 'tok-2']);
    } finally {
      clearCachedCsrfToken();
      apiClient.defaults.adapter = originalAdapter;
    }
  });
});
