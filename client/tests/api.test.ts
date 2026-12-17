import { describe, expect, it } from 'vitest';
import {
  formatIstDateTime,
  getApiErrorCode,
  getApiErrorMessage,
} from '../src/lib/api';

describe('Stage 3 Client API & Formatting Helpers', () => {
  it('formats valid ISO timestamps in Asia/Kolkata and handles empty input', () => {
    expect(formatIstDateTime(null)).toBe('—');
    expect(formatIstDateTime('not-a-date')).toBe('—');
    const formatted = formatIstDateTime('2026-12-18T00:00:00+05:30');
    expect(formatted).toContain('2026');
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
});
