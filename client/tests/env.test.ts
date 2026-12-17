import { describe, expect, it } from 'vitest';
import { normalizeApiBaseUrl } from '../src/config/env';

describe('Client environment helpers', () => {
  it('defaults to localhost /api when env variable is blank', () => {
    expect(normalizeApiBaseUrl(undefined)).toBe('http://localhost:5000/api');
    expect(normalizeApiBaseUrl('   ')).toBe('http://localhost:5000/api');
  });

  it('strips trailing slashes from configured API URL', () => {
    expect(normalizeApiBaseUrl('https://api.example.com/api///')).toBe(
      'https://api.example.com/api'
    );
  });
});
